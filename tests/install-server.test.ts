/**
 * O INSTALADOR DO SERVIDOR (etapa 9b, `server/`): a montagem dos arquivos, as recusas antes de instalar e as regras de que
 * ele depende. A instalação de verdade, do começo ao fim, é o `scripts/smoke-install.sh`, que roda a cada versão.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { beforeAll, describe, expect, it } from 'vitest';

import { ALL_PREFIXES, backupKey, RECIPE_TESTS_PREFIX } from '@/lib/storage/keys';
import { backupStorageConfigFromEnv } from '@/lib/storage/s3';

const root = path.join(__dirname, '..');
const read = (...parts: string[]): string => readFileSync(path.join(...parts), 'utf8');

describe('the files of a version', () => {
  let out: string;
  let inside: string;
  beforeAll(() => {
    out = mkdtempSync(path.join(tmpdir(), 'rende-bundle-'));
    inside = mkdtempSync(path.join(tmpdir(), 'rende-bundle-in-'));
    execFileSync('bash', [path.join(root, 'scripts/build-server-bundle.sh'), '1.2.3', 'someone/rende', 'ghcr.io/someone/rende', out]);
    execFileSync('tar', ['-xzf', path.join(out, 'rende-server.tar.gz'), '-C', inside]);
  });

  const filesInside = (): string[] => readdirSync(inside).filter((name) => !name.startsWith('LICENSE')).sort();

  it('have the version and the images written in them', () => {
    expect(filesInside()).toEqual(['Caddyfile', 'VERSION', 'compose.yml', 'init.sql', 'rende']);
    // A licença do Rende vai junto onde ela existe: só na cópia pública.
    const licenses = existsSync(path.join(root, 'LICENSE')) ? ['LICENSE', 'LICENSE-blender', 'LICENSE-c4d'] : [];
    expect(readdirSync(inside).filter((name) => name.startsWith('LICENSE')).sort()).toEqual(licenses);
    expect(read(out, 'VERSION')).toBe('1.2.3\n');
    expect(read(inside, 'compose.yml')).toContain('image: "ghcr.io/someone/rende:1.2.3"');
    expect(read(inside, 'compose.yml')).toContain('image: "ghcr.io/someone/rende-worker:1.2.3"');
    expect(read(out, 'install.sh')).toContain('https://github.com/someone/rende/releases');
  });

  it('are valid bash, read whole before they run', () => {
    for (const file of [path.join(out, 'install.sh'), path.join(inside, 'rende')]) {
      expect(() => execFileSync('bash', ['-n', file])).not.toThrow();
      expect(readFileSync(file, 'utf8')).toMatch(/\nmain "\$@"\n(?:exit\n)?$/u);
    }
  });

  it('the update knows every file of the version', () => {
    const list = /FILES="([^"]+)"/u.exec(read(inside, 'rende'))?.[1]?.split(' ').sort();
    // As licenças ficam de fora de propósito: um `rende` já instalado não as conhece, e a atualização dele pararia.
    expect(list).toEqual(filesInside());
  });

  // Em Linux só (a conferência lê `/proc/meminfo` e chama `uname`), com programas de mentira na frente do PATH.
  it.runIf(process.platform === 'linux')('refuse a server that does not fit, before they touch it', () => {
    const bin = mkdtempSync(path.join(tmpdir(), 'rende-bin-'));
    const home = path.join(mkdtempSync(path.join(tmpdir(), 'rende-home-')), 'rende');
    const fake = (name: string, body: string): void => {
      writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`);
      chmodSync(path.join(bin, name), 0o755);
    };
    const meminfo = path.join(bin, 'meminfo');
    writeFileSync(meminfo, 'MemTotal:        2000000 kB\n');
    fake('id', 'echo 0');
    fake('uname', '[ "$1" = -s ] && echo Linux || echo aarch64');
    fake('ss', `echo 'LISTEN 0 511 0.0.0.0:80 0.0.0.0:* users:(("nginx",pid=7,fd=6),("nginx",pid=8,fd=6))'`);
    const run = spawnSync('bash', [path.join(out, 'install.sh'), '--check'], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env['PATH']}`, RENDE_HOME: home, RENDE_MEMINFO: meminfo } });
    expect(run.status).toBe(1);
    for (const words of ['This is Linux aarch64', 'Rende needs 4 GB', 'nginx already uses the port 80', 'the port 443', 'Nothing was installed']) expect(run.stdout).toContain(words);
    expect(existsSync(path.join(home, '.env'))).toBe(false);
  });
});

describe('the backup in a bucket outside', () => {
  const farm = { S3_ENDPOINT: 'https://files.farm.test', S3_BUCKET: 'rende', S3_ACCESS_KEY_ID: 'a', S3_SECRET_ACCESS_KEY: 'b', S3_FORCE_PATH_STYLE: 'true' };

  it('uses the bucket of the farm when there is no other', () => {
    expect(backupStorageConfigFromEnv(farm).bucket).toBe('rende');
    expect(backupStorageConfigFromEnv({ ...farm, BACKUP_S3_BUCKET: ' ' }).bucket).toBe('rende');
  });

  it('never mixes the keys of the two', () => {
    const outside = { ...farm, BACKUP_S3_BUCKET: 'cofre', BACKUP_S3_ENDPOINT: 'https://s3.example.com', BACKUP_S3_ACCESS_KEY_ID: 'c' };
    expect(() => backupStorageConfigFromEnv(outside)).toThrow(/S3_SECRET_ACCESS_KEY/u);
    expect(backupStorageConfigFromEnv({ ...outside, BACKUP_S3_SECRET_ACCESS_KEY: 'd' })).toMatchObject({ bucket: 'cofre', endpoint: 'https://s3.example.com', accessKeyId: 'c', secretAccessKey: 'd', region: 'auto' });
  });
});

// O `bucket.ts` recusa um bucket com pasta que ele não conhece: um prefixo novo do Rende tem que entrar na lista.
it('every folder Rende writes in the bucket is on the list', () => {
  const source = read(root, 'src/lib/storage/keys.ts');
  const declared = [...source.matchAll(/^export const \w+_PREFIX = '([^']+)'/gmu)].map((match) => match[1]);
  expect([...ALL_PREFIXES].sort()).toEqual(declared.sort());
  expect(ALL_PREFIXES).toContain(RECIPE_TESTS_PREFIX);
  expect(backupKey(new Date(0)).startsWith('backups/')).toBe(true);
});

/**
 * O `rende update` volta para a versão de antes com o banco novo: ela só roda se a migration nova apenas ACRESCENTOU.
 * As de antes desta regra ficam na lista (nenhuma delas roda numa atualização de quem instalou depois).
 */
it('a migration only adds, so the version before still runs on the new database', () => {
  const before = new Set(['20261013200000_fila_sem_fila', '20261221120000_receitas']);
  const folder = path.join(root, 'prisma/migrations');
  const breaks = /\bDROP\s+(?:TABLE|COLUMN|TYPE|SCHEMA)\b|\bRENAME\b|\bSET\s+NOT\s+NULL\b|\bALTER\s+COLUMN\s+\S+\s+(?:SET\s+DATA\s+)?TYPE\b|\bADD\s+COLUMN\b(?=[^,;]*\bNOT\s+NULL\b)(?![^,;]*\bDEFAULT\b)/iu;
  const found = readdirSync(folder, { withFileTypes: true })
    .filter((item) => item.isDirectory() && !before.has(item.name))
    .filter((item) => breaks.test(read(folder, item.name, 'migration.sql').replace(/--.*$/gmu, '')))
    .map((item) => item.name);
  expect(found).toEqual([]);
});
