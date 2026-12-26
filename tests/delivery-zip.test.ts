/**
 * O ZIP DA ENTREGA (0.9.0, `src/lib/delivery/zip.ts`): guardado, com o tamanho calculado antes do
 * primeiro byte, igual byte a byte toda vez, lido por um leitor independente (o do agente,
 * `agent/unzip.ts`) e pelo `unzip`/`zipfile` do sistema quando existem — e RETOMÁVEL de qualquer
 * byte: o zip feito em dois pedaços, com o ponto de retomada no meio, é o mesmo zip.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { checkpointFits, dosDateTime, entriesDoneAt, packCrcs, planZip, unpackCrcs, ZIP_START, ZipPlanError, ZipReader, ZipSourceError, type OpenEntry, type ZipCheckpoint, type ZipSource } from '@/lib/delivery/zip';

import { extractZip, readZipEntries } from '../agent/unzip';

const dir = mkdtempSync(join(tmpdir(), 'rende-zip-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const MODIFIED = new Date('2026-10-13T15:04:06Z');

function fixture(): { sources: ZipSource[]; data: Map<string, Uint8Array> } {
  const data = new Map<string, Uint8Array>();
  const files: Array<[string, number]> = [
    ['shot0001.png', 70_001],
    ['shot0002.png', 1],
    ['AOV/shot_AOV_Diffuse0001.exr', 150_000],
    ['AOV/shot_AOV_Cryptomatte0001.exr', 0],
    ['ação 01.png', 4096],
  ];
  const sources = files.map(([name, size]) => {
    data.set(name, new Uint8Array(randomBytes(size)));
    return { name, key: `frames/job-7/${name}`, size, modified: MODIFIED };
  });
  return { sources, data };
}

/** Os bytes do "R2" em pedaços de tamanho estranho (o leitor não pode depender do tamanho deles). */
function opener(data: Map<string, Uint8Array>, step = 7_919): OpenEntry {
  return async function* (entry, start) {
    const bytes = data.get(entry.name) as Uint8Array;
    for (let at = start; at < bytes.length; at += step) yield bytes.subarray(at, Math.min(bytes.length, at + step));
  };
}

async function readAll(reader: ZipReader, chunk = 65_536): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  const buffer = new Uint8Array(chunk);
  for (;;) {
    const n = await reader.fill(buffer);
    if (n === 0) break;
    parts.push(buffer.slice(0, n));
  }
  return Buffer.concat(parts);
}

function hasTool(name: string): boolean {
  try {
    execFileSync('which', [name], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

describe('the delivery zip', () => {
  it('has the planned size, the paths as they are, and every file byte-identical (the agent reader)', async () => {
    const { sources, data } = fixture();
    const plan = planZip(sources);
    const zip = await readAll(new ZipReader(plan, opener(data)));
    expect(zip.length).toBe(plan.totalBytes);
    expect(plan.contentBytes).toBe(70_001 + 1 + 150_000 + 0 + 4096);
    const path = join(dir, 'plain.zip');
    writeFileSync(path, zip);
    const entries = await readZipEntries(path);
    expect(entries.map((entry) => [entry.name, entry.method, entry.size])).toEqual(sources.map((source) => [source.name, 0, source.size]));
    const out = join(dir, 'plain');
    await extractZip(path, out);
    for (const source of sources) expect(Buffer.compare(readFileSync(join(out, source.name)), data.get(source.name) as Uint8Array)).toBe(0);
  });

  it('is the same, byte for byte, every time (the resume depends on it)', async () => {
    const { sources, data } = fixture();
    const a = await readAll(new ZipReader(planZip(sources), opener(data, 1000)));
    const b = await readAll(new ZipReader(planZip(sources), opener(data, 65_536)), 4096);
    expect(Buffer.compare(a, b)).toBe(0);
  });

  it('forced to ZIP64 (the >4 GB layout without 4 GB) is read the same', async () => {
    const { sources, data } = fixture();
    const plan = planZip(sources, { forceZip64: true });
    expect(plan.zip64End).toBe(true);
    expect(plan.entries.every((entry) => entry.zip64Size && entry.zip64Offset)).toBe(true);
    const path = join(dir, 'zip64.zip');
    writeFileSync(path, await readAll(new ZipReader(plan, opener(data))));
    const out = join(dir, 'zip64');
    await extractZip(path, out);
    for (const source of sources) expect(Buffer.compare(readFileSync(join(out, source.name)), data.get(source.name) as Uint8Array)).toBe(0);
  });

  it.skipIf(!hasTool('unzip'))('passes `unzip -t` (Info-ZIP), plain and ZIP64', () => {
    for (const name of ['plain.zip', 'zip64.zip']) {
      expect(execFileSync('unzip', ['-t', join(dir, name)]).toString()).toContain('No errors detected');
    }
  });

  it.skipIf(!hasTool('python3'))('passes the Python zipfile test (CRC of every file)', () => {
    for (const name of ['plain.zip', 'zip64.zip']) {
      const out = execFileSync('python3', ['-I', '-c', 'import zipfile,sys; print(zipfile.ZipFile(sys.argv[1]).testzip())', join(dir, name)]).toString().trim();
      expect(out).toBe('None');
    }
  });

  it('resumes from ANY byte with the checkpoint taken there, and the joined zip is the same zip', async () => {
    const { sources, data } = fixture();
    const plan = planZip(sources);
    const whole = await readAll(new ZipReader(plan, opener(data)));
    // Cada fronteira interessante (dentro do cabeçalho, do conteúdo, do descritor, do diretório, do fim) e mais algumas.
    const cuts = new Set<number>([1, plan.totalBytes - 1, plan.centralOffset, plan.centralOffset + 3, plan.endOffset + 5]);
    for (const entry of plan.entries) for (const at of [entry.localOffset + 2, entry.dataOffset, entry.dataOffset + 1, Math.floor((entry.dataOffset + entry.dataEnd) / 2), entry.dataEnd, entry.dataEnd + 3]) cuts.add(at);
    for (const cut of cuts) {
      const first = new ZipReader(plan, opener(data));
      const head = new Uint8Array(cut);
      expect(await first.fill(head)).toBe(cut);
      const checkpoint: ZipCheckpoint = JSON.parse(JSON.stringify(first.checkpoint())) as ZipCheckpoint;
      await first.close();
      expect(checkpointFits(plan, checkpoint)).toBe(true);
      const tail = await readAll(new ZipReader(plan, opener(data), checkpoint));
      expect(Buffer.compare(Buffer.concat([head, tail]), whole)).toBe(0);
    }
  });

  it('a resume point that does not fit the zip is refused (the files changed: start over)', () => {
    const { sources } = fixture();
    const plan = planZip(sources);
    const entry = plan.entries[2] as (typeof plan.entries)[number];
    expect(checkpointFits(plan, ZIP_START)).toBe(true);
    expect(entriesDoneAt(plan, entry.dataEnd)).toBe(3);
    expect(checkpointFits(plan, { offset: entry.dataEnd, crcs: [1, 2], partialCrc: 0 })).toBe(false);
    expect(checkpointFits(plan, { offset: entry.dataOffset, crcs: [1, 2], partialCrc: 99 })).toBe(false);
    expect(checkpointFits(plan, { offset: plan.totalBytes + 1, crcs: [], partialCrc: 0 })).toBe(false);
    expect(() => new ZipReader(plan, opener(new Map()), { offset: 10, crcs: [5], partialCrc: 0 })).toThrow(ZipPlanError);
  });

  it('keeps the CRCs compact in the database (4 bytes per file)', () => {
    const crcs = [0, 1, 0xffffffff, 0x12345678];
    expect(unpackCrcs(packCrcs(crcs))).toEqual(crcs);
    expect(packCrcs(crcs)).toHaveLength(24);
  });

  it('a file shorter or bigger in R2 than on record never makes a wrong zip', async () => {
    const { sources, data } = fixture();
    const plan = planZip(sources);
    const short = new Map(data);
    short.set('shot0001.png', (data.get('shot0001.png') as Uint8Array).subarray(0, 100));
    await expect(readAll(new ZipReader(plan, opener(short)))).rejects.toBeInstanceOf(ZipSourceError);
    const long = new Map(data);
    long.set('shot0002.png', new Uint8Array(50));
    await expect(readAll(new ZipReader(plan, opener(long)))).rejects.toBeInstanceOf(ZipSourceError);
  });

  it('refuses a path twice, an absolute path or an impossible size', () => {
    const base = { key: 'k', size: 1, modified: MODIFIED };
    expect(() => planZip([{ ...base, name: 'a.png' }, { ...base, name: 'a.png' }])).toThrow(ZipPlanError);
    expect(() => planZip([{ ...base, name: '/etc/passwd' }])).toThrow(ZipPlanError);
    expect(() => planZip([{ ...base, name: 'a.png', size: -1 }])).toThrow(ZipPlanError);
  });

  it('dates in São Paulo time, in the DOS format', () => {
    // 15:04:06 UTC = 12:04:06 em São Paulo (UTC-3).
    const { time, date } = dosDateTime(MODIFIED);
    expect(time >> 11).toBe(12);
    expect((time >> 5) & 0x3f).toBe(4);
    expect((time & 0x1f) * 2).toBe(6);
    expect([(date >> 9) + 1980, (date >> 5) & 0xf, date & 0x1f]).toEqual([2026, 10, 13]);
    expect(dosDateTime(new Date('1970-01-01T00:00:00Z')).date).toBe((1 << 5) | 1);
  });

  it('a big job: the sizes add up, and past 4 GB the zip uses ZIP64 where it must', () => {
    const many = Array.from({ length: 3000 }, (_, i) => ({ name: `shot${String(i).padStart(4, '0')}.exr`, key: `k/${i}`, size: 2_000_000, modified: MODIFIED }));
    const plan = planZip(many);
    expect(plan.totalBytes).toBe(plan.endOffset + (plan.zip64End ? 76 : 0) + 22);
    expect(plan.zip64End).toBe(true);
    expect(plan.entries.some((entry) => entry.zip64Offset)).toBe(true);
    expect(plan.entries.every((entry) => !entry.zip64Size)).toBe(true);
    const small = planZip(many.slice(0, 10));
    expect(small.zip64End).toBe(false);
  });
});
