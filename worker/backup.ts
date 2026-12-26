/**
 * O BACKUP DO BANCO, do lado do processo (marco 4): `pg_dump -Fc` para um arquivo temporário,
 * a conferência (assinatura e tamanho, `src/lib/backup/backup.ts`) e o upload para o R2 em
 * `backups/rende-<data>.dump`. O arquivo temporário some no fim, deu certo ou não.
 *
 * O `pg_dump` vem do `postgresql17-client` da imagem do worker (o Dockerfile); `PG_DUMP_BIN` troca o
 * executável (no Mac, que não tem `pg_dump`, o teste usa um que roda o do `postgres:17-alpine` pelo
 * Docker). A senha vai no ambiente (`PGPASSWORD`), nunca nos argumentos.
 */

import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, open, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';

import { dumpProblem, pgEnvironment } from '@/lib/backup/backup';
import { backupKey } from '@/lib/storage/keys';
import type { Storage } from '@/lib/storage/s3';

export interface BackupResult {
  readonly key: string;
  readonly bytes: number;
  readonly seconds: number;
}

/** O fim do stderr do `pg_dump`, para a frase do erro (a senha não passa por ele). */
function tail(text: string, max = 600): string {
  const clean = text.trim();
  return clean.length > max ? `…${clean.slice(-max)}` : clean;
}

/** Roda o `pg_dump` com a saída no arquivo; rejeita com o fim do stderr se ele falhar. */
async function dumpTo(file: string, bin: string, env: Readonly<Record<string, string | undefined>>): Promise<void> {
  const child = spawn(bin, ['--format=custom', '--no-owner', '--no-privileges'], { env: env as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => {
    stderr = (stderr + chunk.toString('utf8')).slice(-4000);
  });
  const exited = new Promise<number | null>((resolve, reject) => {
    child.on('error', (error) => reject(new Error(`could not start ${bin} (${error.message})`)));
    child.on('close', (code) => resolve(code));
  });
  const [code] = await Promise.all([exited, pipeline(child.stdout, createWriteStream(file))]);
  if (code !== 0) throw new Error(`pg_dump exited with ${code}: ${tail(stderr)}`);
}

export async function runBackup(input: { readonly storage: Storage; readonly databaseUrl: string; readonly now: Date; readonly pgDump?: string }): Promise<BackupResult> {
  const started = Date.now();
  const { env } = pgEnvironment(input.databaseUrl);
  const dir = await mkdtemp(join(tmpdir(), 'rende-backup-'));
  const file = join(dir, 'rende.dump');
  try {
    await dumpTo(file, input.pgDump ?? 'pg_dump', { PATH: process.env['PATH'], HOME: process.env['HOME'], PGCONNECT_TIMEOUT: '15', ...env });
    const bytes = (await stat(file)).size;
    const handle = await open(file, 'r');
    const head = new Uint8Array(8);
    await handle.read(head, 0, head.length, 0);
    await handle.close();
    const problem = dumpProblem(head, bytes);
    if (problem !== null) throw new Error(`the backup was not uploaded: ${problem}`);
    const key = backupKey(input.now);
    await input.storage.put(key, createReadStream(file), 'application/octet-stream', bytes);
    return { key, bytes, seconds: Math.round((Date.now() - started) / 100) / 10 };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
