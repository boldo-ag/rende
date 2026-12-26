/**
 * O AGENTE E O R2 (marco 4), com um `fetch` de mentira: baixar a cena retomando de onde parou
 * (`Range`), a recusa do link vencido, o tamanho conferido, a cena do R2 no cache (extraída e
 * reaproveitada), e as saídas subindo por PUT — com a nova tentativa, o link pedido de novo e a
 * desistência que vira a frase da falha.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { AgentApi } from '../agent/api';
import { AgentHttpError } from '../agent/api';
import { prepareScene } from '../agent/scene';
import { downloadToFile, redactUrl, TransferError, uploadOutputs } from '../agent/transfer';
import type { ClaimedTask, OutputFileReport } from '../src/lib/agent/protocol';

import { makeZip } from './support/zip-writer';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'rende-transfer-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const bytes = (n: number): Uint8Array => Uint8Array.from({ length: n }, (_, i) => i % 251);

/** Um corpo que entrega `cut` bytes e cai (a rede no meio do download). */
function brokenBody(data: Uint8Array, cut: number): ReadableStream<Uint8Array> {
  let sent = false;
  return new ReadableStream({
    pull(controller) {
      if (sent) controller.error(new Error('socket hang up'));
      else controller.enqueue(data.slice(0, cut));
      sent = true;
    },
  });
}

/** O bucket de mentira: serve `data`, respeitando o `Range`; a primeira resposta cai no meio. */
function bucket(data: Uint8Array, behaviour: { failFirst?: boolean; status?: number } = {}) {
  const ranges: (string | null)[] = [];
  let calls = 0;
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    calls += 1;
    const range = new Headers(init?.headers).get('range');
    ranges.push(range);
    if (behaviour.status !== undefined) return new Response('no', { status: behaviour.status });
    if (behaviour.failFirst === true && calls === 1) return new Response(brokenBody(data, 1000), { status: 200 });
    if (range !== null) {
      const from = Number(/bytes=(\d+)-/u.exec(range)?.[1] ?? 0);
      return new Response(data.slice(from) as Uint8Array<ArrayBuffer>, { status: 206 });
    }
    return new Response(data as Uint8Array<ArrayBuffer>, { status: 200 });
  }) as typeof fetch;
  return { fetchImpl, ranges };
}

describe('downloading the scene', () => {
  it('resumes from where the network dropped it, and checks the size', async () => {
    const data = bytes(5000);
    const { fetchImpl, ranges } = bucket(data, { failFirst: true });
    const target = join(root, 'scene.zip');
    expect(await downloadToFile('https://r2.example/cenas/x/scene.zip?X-Amz-Signature=secret', target, { expectedBytes: 5000, fetch: fetchImpl })).toBe(5000);
    expect(ranges).toEqual([null, 'bytes=1000-']);
    expect(new Uint8Array(await readFile(target))).toEqual(data);
  });

  it('does not retry an expired or refused link (403), and never prints the signature', async () => {
    const { fetchImpl, ranges } = bucket(bytes(10), { status: 403 });
    const error = await downloadToFile('https://r2.example/cenas/x/scene.zip?X-Amz-Signature=secret', join(root, 'a.zip'), { expectedBytes: 10, fetch: fetchImpl }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(TransferError);
    expect((error as TransferError).status).toBe(403);
    expect(ranges).toHaveLength(1);
    expect(redactUrl('https://r2.example/cenas/x/a.zip?X-Amz-Signature=secret')).toBe('https://r2.example/cenas/x/a.zip');
  });

  it('fails when the bucket has another size than the job says', async () => {
    const { fetchImpl } = bucket(bytes(10));
    await expect(downloadToFile('https://r2.example/a.zip', join(root, 'b.zip'), { expectedBytes: 99, fetch: fetchImpl, attempts: 2 })).rejects.toThrow('stopped at 10 of 99 bytes');
  });
});

describe('a scene from the bucket, in the cache', () => {
  const scene = new TextEncoder().encode('fake c4d');
  const zip = makeZip([
    { name: 'CENA04/CENA04.c4d', data: scene },
    { name: 'CENA04/tex/wood.jpg', data: bytes(64) },
  ]);

  function job(url: string | null, size: number): ClaimedTask['job'] {
    return { id: 'cjob', number: 12, name: 'CENA04', scene: { file: 'CENA04/CENA04.c4d', key: 'cenas/cjob0000000000/CENA04.zip', bytes: size, hash: null, url }, take: null, takeInName: false, c4dVersion: null };
  }

  it('downloads the zip, extracts it, drops the archive and reuses the copy', async () => {
    const { fetchImpl, ranges } = bucket(zip);
    const options = { workDir: join(root, 'work'), allowLocalScenes: false, windows: false, fetch: fetchImpl };
    const first = await prepareScene(job('https://r2.example/cenas/cjob/CENA04.zip?sig', zip.length), options);
    expect(first.reused).toBe(false);
    expect(first.file.endsWith(join('CENA04', 'CENA04.c4d'))).toBe(true);
    expect(new Uint8Array(await readFile(first.file))).toEqual(scene);
    expect((await readFile(join(first.dir, 'CENA04', 'tex', 'wood.jpg'))).length).toBe(64);
    const again = await prepareScene(job('https://r2.example/cenas/cjob/CENA04.zip?sig', zip.length), options);
    expect(again).toMatchObject({ reused: true, file: first.file });
    expect(ranges).toHaveLength(1);
  });

  it('says so when the server sent an R2 scene without a link (no bucket on the server)', async () => {
    await expect(prepareScene(job(null, zip.length), { workDir: join(root, 'work'), allowLocalScenes: true, windows: false })).rejects.toThrow('without a download link');
  });
});

describe('uploading the outputs', () => {
  const files: OutputFileReport[] = [
    { name: 'rende-teste0001.png', bytes: 4, frame: 1, key: null },
    { name: 'AOV/rende-teste_AOV_Cryptomatte0001.exr', bytes: 6, frame: 1, key: null },
  ];

  async function jobDir(): Promise<string> {
    const dir = join(root, 'out', 'job-7');
    await mkdir(join(dir, 'AOV'), { recursive: true });
    await writeFile(join(dir, 'rende-teste0001.png'), 'abcd');
    await writeFile(join(dir, 'AOV', 'rende-teste_AOV_Cryptomatte0001.exr'), 'abcdef');
    return dir;
  }

  function api(signed: { files: string[][] }, verdict?: AgentHttpError): AgentApi {
    const unused = (): Promise<never> => Promise.reject(new Error('not in this test'));
    return {
      hello: unused,
      claim: unused,
      heartbeat: unused,
      complete: unused,
      fail: unused,
      release: unused,
      yieldTask: unused,
      saveFrame: unused,
      uploadUrls: async (_taskId, list) => {
        if (verdict !== undefined) throw verdict;
        signed.files.push(list.map((file) => file.name));
        return { files: list.map((file) => ({ name: file.name, key: `frames/job-7/${file.name}`, url: `https://r2.example/frames/job-7/${file.name}?try=${signed.files.length}`, contentType: 'image/png' })), expiresInSeconds: 900 };
      },
    };
  }

  it('puts every file with the signed type, retries a 5xx, asks a new link after a 403, and returns the keys', async () => {
    const dir = await jobDir();
    const signed = { files: [] as string[][] };
    const puts: string[] = [];
    let crypto = 0;
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      puts.push(`${init?.method} ${url} ${new Headers(init?.headers).get('content-type')} ${(init?.body as Blob).size}`);
      if (url.includes('Cryptomatte')) {
        crypto += 1;
        if (crypto === 1) return new Response('busy', { status: 503 });
        if (crypto === 2) return new Response('expired', { status: 403 });
      }
      return new Response(null, { status: 200 });
    }) as typeof fetch;
    const out = await uploadOutputs({ api: api(signed), taskId: 't1', jobDir: dir, files, fetch: fetchImpl });
    expect(out.map((file) => [file.name, file.key])).toEqual([
      ['AOV/rende-teste_AOV_Cryptomatte0001.exr', 'frames/job-7/AOV/rende-teste_AOV_Cryptomatte0001.exr'],
      ['rende-teste0001.png', 'frames/job-7/rende-teste0001.png'],
    ]);
    // Um pedido para o lote, e outro só para o arquivo cujo link venceu.
    expect(signed.files).toEqual([['rende-teste0001.png', 'AOV/rende-teste_AOV_Cryptomatte0001.exr'], ['AOV/rende-teste_AOV_Cryptomatte0001.exr']]);
    expect(puts.filter((put) => put.includes('Cryptomatte'))).toHaveLength(3);
    expect(puts[0]).toMatch(/^PUT https:\/\/r2\.example\/frames\/job-7\/.* image\/png \d+$/u);
  }, 30_000);

  it('gives up after the tries, with a sentence for the task failure', async () => {
    const dir = await jobDir();
    const fetchImpl = (async () => new Response('nope', { status: 500 })) as unknown as typeof fetch;
    await expect(uploadOutputs({ api: api({ files: [] }), taskId: 't1', jobDir: dir, files: files.slice(0, 1), fetch: fetchImpl, attempts: 2 })).rejects.toThrow('Could not upload rende-teste0001.png to the farm storage after 2 tries');
  }, 30_000);

  it('passes the server verdict (409: not our task anymore) up as it came', async () => {
    const dir = await jobDir();
    const verdict = new AgentHttpError(409, 'CONFLICT', 'TASK_NOT_HELD', 'This task is not running on this machine anymore.');
    await expect(uploadOutputs({ api: api({ files: [] }, verdict), taskId: 't1', jobDir: dir, files })).rejects.toBe(verdict);
  });
});
