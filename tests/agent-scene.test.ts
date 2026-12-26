/**
 * A CENA NO CACHE (`agent/scene.ts`, `agent/scene-key.ts`, `agent/unzip.ts`): a chave `file:`, o
 * `.zip` extraído (e o "zip slip" barrado), a pasta copiada, o `.c4d` com o `tex/` vizinho, a cópia
 * reaproveitada, e a cena que mudou depois do envio.
 */
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ClaimedTask } from '../src/lib/agent/protocol';
import { findSceneFile, prepareScene, SceneError } from '../agent/scene';
import { fileKeyPath, sceneKeyScheme } from '../agent/scene-key';
import { crc32, decodeCp437, decodeName, extractZip, readZipEntries, safeEntryPath, ZipError } from '../agent/unzip';

// ─────────────────────────────── um zip feito à mão ───────────────────────────────

interface ZipItem {
  readonly name: string;
  readonly data?: string;
  readonly method?: 0 | 8;
  readonly badCrc?: boolean;
  readonly flags?: number;
}

/** Monta um zip com o mínimo do formato (cabeçalho local, diretório central, fim). */
function makeZip(items: readonly ZipItem[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const item of items) {
    const name = Buffer.from(item.name, 'utf8');
    const raw = Buffer.from(item.data ?? '', 'utf8');
    const method = item.method ?? 8;
    const body = method === 8 ? deflateRawSync(raw) : raw;
    const crc = item.badCrc === true ? 0x12345678 : crc32(raw);
    const flags = item.flags ?? 0x800;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, body);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + body.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(items.length, 8);
  end.writeUInt16LE(items.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'rende-scene-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('the scene key', () => {
  it('reads file: keys (path or URL), and nothing else', () => {
    expect(sceneKeyScheme('file:/Users/leo/a.c4d')).toBe('file');
    expect(sceneKeyScheme('r2:scenes/abc.zip')).toBe('r2');
    expect(sceneKeyScheme('C:\\cenas\\a.c4d')).toBeNull();
    expect(fileKeyPath('file:/Users/leo/a.c4d', false)).toBe('/Users/leo/a.c4d');
    expect(fileKeyPath('file:///Users/leo/Cena%20A.c4d', false)).toBe('/Users/leo/Cena A.c4d');
    expect(fileKeyPath('file:C:\\cenas\\a.c4d', true)).toBe('C:\\cenas\\a.c4d');
    expect(fileKeyPath('file:relative/a.c4d', false)).toBeNull();
    expect(fileKeyPath('r2:scenes/abc.zip', false)).toBeNull();
  });
});

describe('the zip reader', () => {
  it('extracts stored and deflated files, skips the Finder leftovers, and checks every CRC', async () => {
    const zip = join(root, 'scene.zip');
    await writeFile(
      zip,
      makeZip([
        { name: 'Projeto/' },
        { name: 'Projeto/cena.c4d', data: 'c4d-bytes', method: 0 },
        { name: 'Projeto/tex/madeira.png', data: 'png'.repeat(100) },
        { name: 'Projeto/tex/Ação.png', data: 'acentos' },
        { name: '__MACOSX/Projeto/._cena.c4d', data: 'x' },
        { name: 'Projeto/.DS_Store', data: 'x' },
      ]),
    );
    const out = join(root, 'out');
    await mkdir(out);
    expect(await extractZip(zip, out)).toEqual({ files: 3, bytes: 'c4d-bytes'.length + 300 + 'acentos'.length });
    expect(await readFile(join(out, 'Projeto', 'cena.c4d'), 'utf8')).toBe('c4d-bytes');
    expect(await readFile(join(out, 'Projeto', 'tex', 'Ação.png'), 'utf8')).toBe('acentos');
    expect((await readZipEntries(zip)).map((entry) => entry.name)).toContain('Projeto/tex/madeira.png');
  });

  it('refuses a path that leaves the folder (zip slip), before writing anything', async () => {
    for (const name of ['../evil.c4d', 'a/../../evil', '/etc/evil', 'C:\\evil.c4d']) {
      expect(() => safeEntryPath(name), name).toThrow(ZipError);
    }
    const zip = join(root, 'evil.zip');
    await writeFile(zip, makeZip([{ name: 'ok.c4d', data: 'fine' }, { name: '../../evil.txt', data: 'bad' }]));
    const out = join(root, 'out');
    await mkdir(out);
    await expect(extractZip(zip, out)).rejects.toThrow(/unsafe path/u);
    await expect(readFile(join(out, 'ok.c4d'))).rejects.toThrow();
  });

  it('refuses damaged, encrypted and unknown files', async () => {
    const out = join(root, 'out');
    await mkdir(out);
    const damaged = join(root, 'damaged.zip');
    await writeFile(damaged, makeZip([{ name: 'a.c4d', data: 'abc', badCrc: true }]));
    await expect(extractZip(damaged, out)).rejects.toThrow(/damaged/u);
    const locked = join(root, 'locked.zip');
    await writeFile(locked, makeZip([{ name: 'a.c4d', data: 'abc', flags: 0x801 }]));
    await expect(extractZip(locked, out)).rejects.toThrow(/encrypted/u);
    const text = join(root, 'not.zip');
    await writeFile(text, 'this is not a zip file at all, but it is long enough');
    await expect(extractZip(text, out)).rejects.toThrow(/not a zip/u);
  });

  it('decodes old Windows (CP437) names and UTF-8 names without the flag', () => {
    expect(decodeCp437(Buffer.from([0x41, 0x87, 0x83, 0x6f]))).toBe('Açâo');
    expect(decodeName(Buffer.from('Ação.png', 'utf8'), 0)).toBe('Ação.png');
    expect(decodeName(Buffer.from([0x41, 0x87]), 0)).toBe('Aç');
  });
});

// ─────────────────────────────── prepareScene ───────────────────────────────

function job(key: string | null, file: string, hash: string | null = null): ClaimedTask['job'] {
  return { id: 'j1', number: 12, name: 'Teste', scene: { file, key, bytes: null, hash, url: null }, take: null, takeInName: false, c4dVersion: '2026.4' };
}

const sha256 = (data: string): string => createHash('sha256').update(data).digest('hex');

describe('prepareScene', () => {
  const options = (): { workDir: string; allowLocalScenes: boolean; windows: boolean } => ({ workDir: join(root, 'work'), allowLocalScenes: true, windows: false });

  it('copies a loose .c4d with its tex/ folder, never touches the original, and reuses the copy', async () => {
    const artist = join(root, 'artist');
    await mkdir(join(artist, 'tex'), { recursive: true });
    await writeFile(join(artist, 'shot.c4d'), 'scene');
    await writeFile(join(artist, 'tex', 'wood.png'), 'png');
    await writeFile(join(artist, 'other.c4d'), 'not this one');

    const first = await prepareScene(job(`file:${join(artist, 'shot.c4d')}`, 'shot.c4d', sha256('scene')), options());
    expect(first.reused).toBe(false);
    expect(first.dir.startsWith(join(root, 'work', 'scenes'))).toBe(true);
    expect(await readFile(first.file, 'utf8')).toBe('scene');
    expect(await readFile(join(first.dir, 'tex', 'wood.png'), 'utf8')).toBe('png');
    await expect(readFile(join(first.dir, 'other.c4d'))).rejects.toThrow();

    const again = await prepareScene(job(`file:${join(artist, 'shot.c4d')}`, 'shot.c4d', sha256('scene')), options());
    expect(again).toMatchObject({ reused: true, dir: first.dir, file: first.file });
  });

  it('extracts a .zip and finds the scene by the job file name', async () => {
    const zip = join(root, 'projeto.zip');
    await writeFile(zip, makeZip([{ name: 'Projeto/cenas/shot.c4d', data: 'scene' }, { name: 'Projeto/tex/a.png', data: 'png' }]));
    const scene = await prepareScene(job(`file:${zip}`, 'shot.c4d'), options());
    expect(scene.file).toBe(join(scene.dir, 'Projeto', 'cenas', 'shot.c4d'));
  });

  it('copies a folder, and takes the only .c4d at its root when the name does not match', async () => {
    const folder = join(root, 'Projeto');
    await mkdir(join(folder, 'tex'), { recursive: true });
    await writeFile(join(folder, 'final_v3.c4d'), 'scene');
    const scene = await prepareScene(job(`file:${folder}`, 'final.c4d'), options());
    expect(await readFile(scene.file, 'utf8')).toBe('scene');
    expect(await findSceneFile(scene.dir, 'missing.c4d')).toBe(scene.file);
  });

  it('refuses what it cannot (or must not) read', async () => {
    const artist = join(root, 'artist');
    await mkdir(artist, { recursive: true });
    await writeFile(join(artist, 'shot.c4d'), 'changed after the job was sent');
    const cases: Array<[ClaimedTask['job'], RegExp, Partial<ReturnType<typeof options>>?]> = [
      [job(null, 'shot.c4d'), /no scene the agent can fetch/u],
      [job('r2:scenes/abc.zip', 'shot.c4d'), /cannot fetch scenes from "r2"/u],
      [job(`file:${join(artist, 'shot.c4d')}`, 'shot.c4d'), /turned off/u, { allowLocalScenes: false }],
      [job('file:relative.c4d', 'shot.c4d'), /not an absolute file path/u],
      [job(`file:${join(artist, 'nope.c4d')}`, 'nope.c4d'), /not there/u],
      [job(`file:${join(artist, 'shot.c4d')}`, 'shot.c4d', sha256('the original scene')), /changed after the job was sent/u],
    ];
    for (const [input, message, extra] of cases) {
      const error = await prepareScene(input, { ...options(), ...extra }).catch((caught: unknown) => caught);
      expect(error, String(message)).toBeInstanceOf(SceneError);
      expect((error as Error).message).toMatch(message);
    }
  });
});
