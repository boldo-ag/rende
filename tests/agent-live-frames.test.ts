/**
 * OS FRAMES AO VIVO (`agent/live-frames.ts`, 0.7.0), sem C4D: a régua de "o frame terminou" que o
 * teste com o `Commandline` de mentira não provoca — os arquivos parados por `settleMs` (a torre, com
 * o stdout em blocos, não tem a linha do frame seguinte a tempo) —, o AOV que chega atrasado depois
 * disso, a ordem da fila e o fim da tarefa que reconhece o que já subiu. E (0.8.1, a queda de
 * 13/10/2026) o servidor que não responde: os frames esperam, em ordem, e vão quando ele volta — a não
 * ser que ele volte dizendo que a tarefa não é mais desta máquina.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AgentHttpError, AgentNetworkError, type AgentApi } from '../agent/api';
import { sleep } from '../agent/backoff';
import { LiveFrames } from '../agent/live-frames';
import { createLogger } from '../agent/logger';
import type { FrameRequestInput } from '../src/lib/agent/protocol';

let root: string;
let jobDir: string;
let sceneDir: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'rende-live-'));
  jobDir = join(root, 'out', 'job-7');
  sceneDir = join(root, 'scene');
  await mkdir(join(jobDir, 'AOV'), { recursive: true });
  await mkdir(sceneDir, { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** O servidor da vez: `up` responde; `down` não responde (a rede); `gone` diz que a tarefa não é mais desta máquina. */
type ServerState = { now: 'up' | 'down' | 'gone' };

function setup(server: ServerState = { now: 'up' }, timing?: (frame: number) => { seconds: number | null; redshiftSeconds: number | null } | null) {
  const saved: FrameRequestInput[] = [];
  const puts: string[] = [];
  const unused = (): Promise<never> => Promise.reject(new Error('not in this test'));
  const api: AgentApi = {
    hello: unused,
    claim: unused,
    heartbeat: unused,
    complete: unused,
    fail: unused,
    release: unused,
    yieldTask: unused,
    uploadUrls: async (_taskId, list) => ({
      files: list.map((file) => ({ name: file.name, key: `frames/job-7/${file.name}`, url: `https://r2.example/frames/job-7/${file.name}`, contentType: 'image/png' })),
      expiresInSeconds: 900,
    }),
    saveFrame: async (_taskId, body) => {
      if (server.now === 'down') throw new AgentNetworkError('Could not reach http://rende (ECONNREFUSED).');
      if (server.now === 'gone') throw new AgentHttpError(409, 'CONFLICT', 'TASK_NOT_HELD', 'This task is not running on this machine anymore.');
      saved.push(body);
      return { ok: true, framesSaved: new Set(saved.map((frame) => frame.frame)).size };
    },
  };
  const fetchImpl = (async (url: string) => {
    puts.push(new URL(url).pathname.replace('/frames/job-7/', ''));
    return new Response(null, { status: 200 });
  }) as typeof fetch;
  const live = new LiveFrames({
    api,
    taskId: 't1',
    label: 'job #7 frames 1-3',
    logger: createLogger({ out: () => undefined, err: () => undefined }),
    files: { jobDir, base: 'shot', sceneDir, sceneSnapshot: new Map() },
    frames: [1, 2, 3],
    signal: new AbortController().signal,
    settleMs: 300,
    fetch: fetchImpl,
    serverBackoff: { baseMs: 20, maxMs: 40 },
    ...(timing === undefined ? {} : { timing }),
  });
  return { live, saved, puts };
}

const settled = async (live: LiveFrames): Promise<void> => {
  await (live as unknown as { working: Promise<void> | null }).working;
};

describe('LiveFrames', () => {
  it('sends the time of the frame with it when the log already has it (marco 8), and nothing when it does not', async () => {
    const { live, saved } = setup({ now: 'up' }, (frame) => (frame === 1 ? { seconds: 12.5, redshiftSeconds: 10 } : null));
    await writeFile(join(jobDir, 'shot0001.png'), 'png');
    await writeFile(join(jobDir, 'shot0002.png'), 'png');
    await live.poll(new Set([1, 2]), 3);
    await settled(live);
    expect(saved.map((frame) => [frame.frame, frame.seconds, frame.redshiftSeconds])).toEqual([
      [1, 12.5, 10],
      [2, undefined, undefined],
    ]);
  });

  it('waits for a frame without the next line: its files must stand still for settleMs; then a late AOV goes too', async () => {
    const { live, saved, puts } = setup();
    await writeFile(join(jobDir, 'shot0001.png'), 'png');
    // Sem a linha do frame seguinte e sem a imagem dele: espera os arquivos pararem.
    await live.poll(new Set([1]), null);
    expect(live.decided).toBe(0);
    // Mudou (o multipass chegou): a espera recomeça.
    await sleep(150);
    await writeFile(join(jobDir, 'AOV', 'shot_diffuse_0001.exr'), 'exr');
    await live.poll(new Set([1]), null);
    await sleep(200);
    await live.poll(new Set([1]), null);
    expect(live.decided).toBe(0);
    await sleep(350);
    await live.poll(new Set([1]), null);
    expect(live.decided).toBe(1);
    await settled(live);
    expect(saved.map((frame) => [frame.frame, frame.files.map((file) => file.name)])).toEqual([[1, ['AOV/shot_diffuse_0001.exr', 'shot0001.png']]]);

    // Um AOV do frame 1 que chegou depois (o Cryptomatte da raiz): quando o C4D passa para o 2, ele
    // sobe (só ele) e o frame 1 é registrado de novo, agora com os três.
    await writeFile(join(jobDir, 'shot_AOV_Cryptomatte0001.exr'), 'crypto');
    await live.poll(new Set([1]), 2);
    await settled(live);
    expect(saved.map((frame) => [frame.frame, frame.files.length])).toEqual([
      [1, 2],
      [1, 3],
    ]);
    expect(puts).toEqual(['AOV/shot_diffuse_0001.exr', 'shot0001.png', 'AOV/shot_AOV_Cryptomatte0001.exr']);
    expect(live.saved).toBe(1);
  });

  it('decides in order, only frames with a main image, and the end of the task knows what is already up', async () => {
    const { live, saved, puts } = setup();
    await writeFile(join(jobDir, 'shot0001.png'), 'png1');
    await writeFile(join(jobDir, 'shot0003.png'), 'png3');
    // O 3 tem imagem, mas o 2 não: só o 1 (o C4D renderiza em ordem; o 2 sem imagem não é um frame feito).
    await live.poll(new Set([1, 3]), 3);
    await settled(live);
    expect(saved.map((frame) => frame.frame)).toEqual([1]);

    await writeFile(join(jobDir, 'shot0002.png'), 'png2');
    await live.finish(new Set([1, 2, 3]), 3);
    expect(saved.map((frame) => frame.frame)).toEqual([1, 2]);
    expect(live.stoppedBecause).toBe('the render ended');

    // O fim da tarefa: o 1 e o 2 subiram e não mudaram; o 3 (e o 1 que mudou depois) sobem agora.
    await writeFile(join(jobDir, 'shot0001.png'), 'png1-again');
    const files = ['shot0001.png', 'shot0002.png', 'shot0003.png'].map((name, i) => ({ name, bytes: name === 'shot0001.png' ? 10 : 4, frame: i + 1, key: null }));
    const { ready, todo } = await live.split(jobDir, files);
    expect(ready.map((file) => [file.name, file.key])).toEqual([['shot0002.png', 'frames/job-7/shot0002.png']]);
    expect(todo.map((file) => file.name)).toEqual(['shot0001.png', 'shot0003.png']);
    expect(puts).toEqual(['shot0001.png', 'shot0002.png']);
  });

  it('the server is down (0.8.1): the frames wait, in order, and are registered when it is back', async () => {
    const server: ServerState = { now: 'down' };
    const { live, saved } = setup(server);
    for (const f of [1, 2, 3]) await writeFile(join(jobDir, `shot000${f}.png`), `png${f}`);
    await live.poll(new Set([1, 2]), 3);
    await sleep(150);
    // Nada registrado, mas a fila não parou: o 1 e o 2 esperam.
    expect(saved).toEqual([]);
    expect(live.stoppedBecause).toBeNull();
    expect(live.decided).toBe(2);
    server.now = 'up';
    await sleep(150);
    await settled(live);
    expect(saved.map((frame) => frame.frame)).toEqual([1, 2]);
    expect(live.saved).toBe(2);
    expect(live.stoppedBecause).toBeNull();
  });

  it('the server is back saying the task is not ours (409): the waiting frames are dropped, as before', async () => {
    const server: ServerState = { now: 'down' };
    const { live, saved } = setup(server);
    for (const f of [1, 2]) await writeFile(join(jobDir, `shot000${f}.png`), `png${f}`);
    await live.poll(new Set([1]), 2);
    await sleep(100);
    server.now = 'gone';
    await sleep(150);
    await settled(live);
    expect(saved).toEqual([]);
    expect(live.stoppedBecause).toMatch(/takes no more frames/u);
  });

  it('the render ends while the server is down: one last try, then the rest goes at the end of the task', async () => {
    const server: ServerState = { now: 'down' };
    const { live, saved } = setup(server);
    for (const f of [1, 2, 3]) await writeFile(join(jobDir, `shot000${f}.png`), `png${f}`);
    await live.poll(new Set([1, 2]), 3);
    await sleep(50);
    await live.finish(new Set([1, 2, 3]), 3);
    expect(saved).toEqual([]);
    expect(live.stoppedBecause).toMatch(/go at the end of the task/u);
  });
});
