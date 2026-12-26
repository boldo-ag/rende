/**
 * UMA TAREFA INTEIRA (`agent/task.ts`), com um C4D de mentira — `Commandline` e `c4dpy` em bash, que
 * escrevem as imagens e o JSON do probe como os de verdade — e uma API de mentira. Confere os
 * caminhos que o teste de ponta a ponta no Mac não consegue provocar de propósito: a linha fatal, o
 * frame que faltou, o "pare" do servidor, o Ctrl-C (`release`), o 409 e o servidor fora do ar. E,
 * desde o marco 5, ceder no fim do frame (`yield`) e o probe lido ao lado do render (`runAgent`). E,
 * desde a 0.7.0, os frames ao vivo: cada frame sobe para um bucket de mentira (um servidor HTTP local)
 * e é registrado assim que o C4D começa o seguinte, antes de o bloco acabar.
 *
 * A instalação de mentira é "Linux" (o `bash` carrega o `setup_c4d_env` e roda `./Commandline`):
 * o mesmo caminho do agente numa VM, e roda em qualquer macOS ou Linux.
 */
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { z } from 'zod';

import { HeartbeatResponse, type ClaimedTask, type ClaimSlot } from '../src/lib/agent/protocol';
import { runAgent } from '../agent/agent';
import { AgentHttpError, AgentNetworkError, type AgentApi } from '../agent/api';
import type { C4dInstall } from '../agent/c4d';
import type { AgentConfig } from '../agent/config';
import { NoRoomJobs } from '../agent/disk';
import { LICENSE_PAUSE_MS, LicenseGate } from '../agent/license';
import { EXIT_RELEASED } from '../agent/maintenance';
import { EXIT_UPDATE } from '../agent/update';
import { createLogger } from '../agent/logger';
import { runningPids } from '../agent/process';
import { FIRST_FRAME_MINUTES, noProgressLimitMs, ProgressWatch, runTask, type TaskContext } from '../agent/task';

const FAKE_COMMANDLINE = `#!/bin/bash
# Um Commandline de mentira: escreve a imagem principal e um Cryptomatte de cada frame, com as linhas
# de tempo do log Debug. FAKE_C4D_CRYPTO=scene grava o Cryptomatte na pasta da cena (como na torre); o
# padrão é a raiz do job (como neste Mac). FAKE_C4D_FRAMELESS=1 grava também arquivos sem frame no nome.
start=1; end=1; step=1; out=""; scene=""
while [ $# -gt 0 ]; do
  case "$1" in
    -frame) start=$2; end=$3; step=$4; shift 4 ;;
    -oimage) out=$2; shift 2 ;;
    -render) scene=$2; shift 2 ;;
    *) shift ;;
  esac
done
mode="\${FAKE_C4D_MODE:-ok}"
echo "Loading Project: fake"
if [ "$mode" = "fatal" ]; then echo "Asset Error: tex (Material)"; echo "Rendering failed: Asset missing"; sleep 30; exit 2; fi
if [ "$mode" = "license" ]; then echo "Error: Invalid License"; sleep 30; exit 2; fi
if [ "$mode" = "hang" ]; then sleep 30; fi
dir=$(dirname "$out")
cryptodir="$dir"
if [ "\${FAKE_C4D_CRYPTO:-root}" = "scene" ]; then cryptodir=$(dirname "$scene"); fi
if [ "\${FAKE_C4D_FRAMELESS:-0}" = "1" ]; then printf 'notes' > "$dir/render-notes.txt"; printf 'exr' > "$(dirname "$scene")/scene_AOV_Extra.exr"; fi
f=$start
while [ $f -le $end ]; do
  echo "Rendering frame $f at <$(date '+%a %b %e %H:%M:%S %Y')>"
  echo "Redshift Debug: Status: Frame $f: Update Start"
  if [ "$mode" = "crash" ] && [ $f -ge $((start + 3)) ]; then sleep 0.2; exit 3; fi
  echo "Progress: 50%"
  echo "Redshift Info: Rendering frame $f..."
  sleep "\${FAKE_C4D_SLEEP:-0.1}"
  if [ "$mode" = "missing" ] && [ $f -eq $end ]; then break; fi
  echo "Redshift Info: Rendering time: 0.1s (1 device(s) used)"
  printf 'exr' > "$(printf '%s/scene_AOV_Cryptomatte%04d.exr' "$cryptodir" $f)"
  echo "Redshift Debug: Summary: Profile: Update:00:00.010 (00:00.001/00:00.000/00:00.001/00:00.000) Render:00:00.100 (00:00.050/00:00.001) Output:00:00.004 Total:00:00.114"
  printf 'png' > "$(printf '%s%04d.png' "$out" $f)"
  f=$((f + step))
done
echo "Rendering successful: 0.5 sec."
if [ "$mode" = "stuck" ]; then sleep 30; fi
`;

const FAKE_C4DPY = `#!/bin/bash
out=""; scene=""
while [ $# -gt 0 ]; do
  case "$1" in
    --out) out=$2; shift 2 ;;
    --thumb) shift 2 ;;
    *.c4d) scene=$1; shift ;;
    *) shift ;;
  esac
done
if [ "\${FAKE_C4D_MODE:-ok}" = "license" ]; then
  echo "Open the ApplicationManager to assign a license: mxapp://localhost/open/v1?source=net.maxon.cinema4d.cmdline&version=2026.400"
  echo 'Error: License needs activation. <a href="?activatemxapp=">Click here to activate the license..</a>'
  echo "C4D END"
  exit 0
fi
json='{"ok": true, "versaoC4D": 2026400, "render": {"largura": 320, "altura": 180, "frames": {"modo": "all", "inicio": 1, "fim": 12, "passo": 1}}, "takes": [], "assets": {"total": 1, "faltando": 1, "faltandoEmUso": 1, "lista": [{"arquivo": "tex/x.png", "dono": "M", "usado": true}]}}'
printf '%s' "$json" > "$out"
echo "RENDE_PROBE $json"
`;

interface Call {
  readonly name: string;
  readonly body?: unknown;
  /** A tarefa da chamada (as pistas: duas tarefas ao mesmo tempo). */
  readonly taskId?: string;
  /** Quando a chamada chegou (os frames ao vivo). */
  readonly at?: number;
}

/** Um bucket de mentira: um servidor HTTP local que aceita PUT e guarda a chave e o tamanho de cada um. */
async function localBucket() {
  const puts: Array<{ readonly key: string; readonly bytes: number }> = [];
  const server = createServer((request, response) => {
    let bytes = 0;
    request.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
    });
    request.on('end', () => {
      puts.push({ key: decodeURIComponent(new URL(request.url ?? '/', 'http://bucket').pathname.slice(1)), bytes });
      response.statusCode = request.method === 'PUT' ? 200 : 405;
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    puts,
    url: (key: string): string => `http://127.0.0.1:${port}/${encodeURIComponent(key)}`,
    close: (): Promise<void> => new Promise((resolve) => server.close(() => resolve())),
  };
}

/**
 * A API de mentira com o bucket: `upload-urls` assina para o bucket local, e `frames` guarda cada
 * frame registrado (com a hora). `refuseFrame`: o servidor responde 409 a esse frame.
 */
function liveApi(bucket: Awaited<ReturnType<typeof localBucket>>, behaviour: { refuseFrame?: number } = {}): { api: AgentApi; calls: Call[] } {
  const { api, calls } = fakeApi();
  // Os frames registrados de cada tarefa (duas pistas: duas tarefas ao mesmo tempo).
  const saved = new Map<string, number>();
  api.uploadUrls = async (_taskId, list) => ({
    files: list.map((file) => ({ name: file.name, key: `frames/job-7/${file.name}`, url: bucket.url(`frames/job-7/${file.name}`), contentType: 'application/octet-stream' })),
    expiresInSeconds: 900,
  });
  api.saveFrame = async (taskId, body) => {
    calls.push({ name: 'frame', body, at: Date.now(), taskId });
    if (body.frame === behaviour.refuseFrame) throw new AgentHttpError(409, 'CONFLICT', 'TASK_NOT_HELD', 'not yours');
    saved.set(taskId, (saved.get(taskId) ?? 0) + 1);
    return { ok: true, framesSaved: saved.get(taskId) ?? 0 };
  };
  const complete = api.complete;
  api.complete = async (taskId, body) => {
    const reply = await complete(taskId, body);
    (calls.at(-1) as { at?: number }).at = Date.now();
    return reply;
  };
  return { api, calls };
}

type Beat = z.input<typeof HeartbeatResponse>;

function fakeApi(behaviour: { heartbeat?: (count: number) => Beat | Promise<Beat>; complete?: (count: number) => Promise<void>; claim?: (slot: ClaimSlot) => ClaimedTask | null } = {}): { api: AgentApi; calls: Call[] } {
  const calls: Call[] = [];
  let beats = 0;
  let completes = 0;
  const api: AgentApi = {
    hello: () => Promise.reject(new Error('not in this test')),
    claim: async (slot = 'render') => {
      calls.push({ name: `claim:${slot}` });
      return behaviour.claim === undefined ? null : behaviour.claim(slot);
    },
    heartbeat: async (_taskId, framesDone, framePercent) => {
      beats += 1;
      calls.push({ name: 'heartbeat', body: { framesDone, framePercent } });
      return HeartbeatResponse.parse(behaviour.heartbeat === undefined ? { stop: false, leaseSeconds: 180 } : await behaviour.heartbeat(beats));
    },
    complete: async (taskId, body) => {
      completes += 1;
      calls.push({ name: 'complete', body, taskId });
      if (behaviour.complete !== undefined) await behaviour.complete(completes);
      return { ok: true };
    },
    fail: async (_taskId, body) => {
      calls.push({ name: 'fail', body });
      return { ok: true, final: false };
    },
    release: async (_taskId, body) => {
      calls.push({ name: 'release', ...(body === undefined || Object.keys(body).length === 0 ? {} : { body }) });
      return { ok: true };
    },
    yieldTask: async (_taskId, body) => {
      calls.push({ name: 'yield', body });
      return { ok: true, kept: body.framesDone, requeued: 0 };
    },
    uploadUrls: () => Promise.reject(new Error('not in this test')),
    saveFrame: () => Promise.reject(new Error('not in this test')),
  };
  return { api, calls };
}

describe('the no-progress limit (15/10/2026)', () => {
  const minutes = (value: number): number => value * 60_000;

  it('gives the first frame of the block at least 2 hours (it loads the scene), and never less than the setting', () => {
    expect(FIRST_FRAME_MINUTES).toBe(120);
    expect(noProgressLimitMs(45, 0, 0)).toBe(minutes(120));
    expect(noProgressLimitMs(180, 0, 0)).toBe(minutes(180));
  });

  it('follows the slowest frame of the block afterwards: 3 times it, or the setting, whichever is bigger', () => {
    // O job #16: frames de ~22 min por placa. O limite vira 66 min, e não os 45 que mataram o bloco.
    expect(noProgressLimitMs(45, 2, minutes(22))).toBe(minutes(66));
    expect(noProgressLimitMs(45, 5, minutes(1))).toBe(minutes(45));
  });
});

describe('the stalled Cinema 4D watch (0.16.1)', () => {
  const minutes = (value: number): number => value * 60_000;

  it('keeps a first frame of 2 h 20 min alive while its percent moves (the job #25)', () => {
    // O frame 151 do #25: ~2 h 20 min numa placa, e o percentual subindo o tempo todo.
    const watch = new ProgressWatch(45, 0);
    watch.frameStarted(minutes(1));
    for (let percent = 1; percent <= 100; percent += 1) {
      const now = minutes(1 + percent * 1.4);
      watch.progress(percent, now);
      expect(watch.stalled(now + minutes(1))).toBe(false);
    }
    expect(watch.frames(1, minutes(141))).toBe(true);
    expect(watch.stalled(minutes(142))).toBe(false);
  });

  it('still stops a Cinema 4D that froze: the same percent repeated is not progress', () => {
    const watch = new ProgressWatch(45, 0);
    watch.frameStarted(minutes(1));
    watch.progress(37, minutes(30));
    // Travado no 37%: a linha repetida não renova nada.
    watch.progress(37, minutes(100));
    watch.progress(37, minutes(149));
    expect(watch.stalled(minutes(150))).toBe(false);
    expect(watch.stalled(minutes(151))).toBe(true);
    expect(watch.limitMs()).toBe(minutes(120));
  });

  it('stops a first frame that never shows a percent after 2 h, as before', () => {
    const watch = new ProgressWatch(45, 0);
    expect(watch.stalled(minutes(120))).toBe(false);
    expect(watch.stalled(minutes(121))).toBe(true);
  });

  it('measures the slowest frame from the frames, not from the percent lines', () => {
    const watch = new ProgressWatch(45, 0);
    watch.progress(50, minutes(10));
    expect(watch.frames(1, minutes(22))).toBe(true);
    expect(watch.frames(1, minutes(23))).toBe(false);
    // O frame levou 22 min (com a cena abrindo): o limite vira 3 × 22.
    expect(watch.limitMs()).toBe(minutes(66));
    // Um frame novo que começa também é sinal de vida.
    watch.frameStarted(minutes(80));
    expect(watch.stalled(minutes(145))).toBe(false);
    expect(watch.stalled(minutes(147))).toBe(true);
  });
});

describe.skipIf(process.platform === 'win32')('runTask, with a fake Cinema 4D', () => {
  let root: string;
  let install: C4dInstall;
  let scene: string;
  let previousMode: string | undefined;
  let previousSleep: string | undefined;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'rende-task-'));
    const c4d = join(root, 'c4d');
    await mkdir(c4d);
    await writeFile(join(c4d, 'setup_c4d_env'), '# o ambiente do C4D (de mentira)\n');
    await writeFile(join(c4d, 'Commandline'), FAKE_COMMANDLINE);
    await writeFile(join(c4d, 'c4dpy'), FAKE_C4DPY);
    await chmod(join(c4d, 'Commandline'), 0o755);
    await chmod(join(c4d, 'c4dpy'), 0o755);
    install = { platform: 'linux', dir: c4d, binDir: c4d, commandline: join(c4d, 'Commandline'), c4dpy: join(c4d, 'c4dpy'), version: '2026.4' };
    scene = join(root, 'artist', 'scene.c4d');
    await mkdir(join(root, 'artist'));
    await writeFile(scene, 'scene');
    previousMode = process.env['FAKE_C4D_MODE'];
    previousSleep = process.env['FAKE_C4D_SLEEP'];
  });

  afterEach(async () => {
    if (previousMode === undefined) delete process.env['FAKE_C4D_MODE'];
    else process.env['FAKE_C4D_MODE'] = previousMode;
    if (previousSleep === undefined) delete process.env['FAKE_C4D_SLEEP'];
    else process.env['FAKE_C4D_SLEEP'] = previousSleep;
    delete process.env['FAKE_C4D_CRYPTO'];
    delete process.env['FAKE_C4D_FRAMELESS'];
    await rm(root, { recursive: true, force: true });
  });

  function context(api: AgentApi, shutdown = new AbortController()): TaskContext {
    const config: AgentConfig = {
      serverUrl: 'http://localhost:3005',
      token: 'unused',
      tokenSource: 'test',
      workDir: join(root, 'work'),
      c4dDir: install.dir,
      allowLocalScenes: true,
      noProgressMinutes: 45,
      renderLanes: 1,
      gpuGroups: null,
      redshiftLog: 'Info',
      configFile: null,
      dev: true,
    };
    return { api, config, install, arch: 'x64', logger: createLogger({ out: () => undefined, err: () => undefined }), probeScript: join(root, 'probe.py'), heartbeatSeconds: 0.2, shutdown: shutdown.signal };
  }

  function task(kind: 'PROBE' | 'RENDER', frames: { start: number; end: number } | null = { start: 1, end: 4 }, jobNumber = 7): ClaimedTask {
    return {
      id: `task-${kind}-${jobNumber}`,
      kind,
      index: kind === 'PROBE' ? 0 : 1,
      attempt: 1,
      frames: frames === null || kind === 'PROBE' ? null : { ...frames, step: 1, count: frames.end - frames.start + 1 },
      job: { id: `job-${jobNumber}`, number: jobNumber, name: 'Teste', scene: { file: 'scene.c4d', key: `file:${scene}`, bytes: 5, hash: null, url: null }, take: null, takeInName: false, c4dVersion: '2026.4' },
      recipe: null,
      uploadOutputs: false,
      upscale: null,
    };
  }

  const names = (calls: readonly Call[]): string[] => calls.map((call) => call.name).filter((name) => name !== 'heartbeat' && !name.startsWith('claim:'));

  it('reads the scene: complete with the probe JSON', async () => {
    const { api, calls } = fakeApi();
    expect(await runTask(task('PROBE'), context(api))).toBe('completed');
    expect(names(calls)).toEqual(['complete']);
    expect(calls.at(-1)?.body).toMatchObject({ framesDone: 0, files: [], probe: { ok: true, render: { largura: 320 } } });
  });

  it('renders: counts the frames by the files, moves the Cryptomatte into AOV/ and lists every file', async () => {
    const { api, calls } = fakeApi();
    expect(await runTask(task('RENDER'), context(api))).toBe('completed');
    const body = calls.find((call) => call.name === 'complete')?.body as { framesDone: number; files: Array<{ name: string; frame: number | null }> };
    expect(body.framesDone).toBe(4);
    expect(body.files.map((file) => file.name)).toEqual([
      'AOV/scene_AOV_Cryptomatte0001.exr',
      'AOV/scene_AOV_Cryptomatte0002.exr',
      'AOV/scene_AOV_Cryptomatte0003.exr',
      'AOV/scene_AOV_Cryptomatte0004.exr',
      'scene0001.png',
      'scene0002.png',
      'scene0003.png',
      'scene0004.png',
    ]);
    expect((await readdir(join(root, 'work', 'out', 'job-7'))).sort()).toEqual(['AOV', 'scene0001.png', 'scene0002.png', 'scene0003.png', 'scene0004.png']);
    // O original do artista ficou como estava, e o render saiu da cópia.
    expect(await readdir(join(root, 'artist'))).toEqual(['scene.c4d']);
  });

  it('a take sent with others (22/10/2026): the take goes in the file names', async () => {
    const { api, calls } = fakeApi();
    const base = task('RENDER', { start: 1, end: 2 }, 8);
    expect(await runTask({ ...base, job: { ...base.job, take: 'Wide', takeInName: true } }, context(api))).toBe('completed');
    const body = calls.find((call) => call.name === 'complete')?.body as { files: Array<{ name: string }> };
    expect(body.files.map((file) => file.name).filter((name) => !name.startsWith('AOV/'))).toEqual(['scene_Wide0001.png', 'scene_Wide0002.png']);
  });

  it('fails early on a fatal line, with the line, the warning before it and the end of the log', async () => {
    process.env['FAKE_C4D_MODE'] = 'fatal';
    const { api, calls } = fakeApi();
    const started = Date.now();
    expect(await runTask(task('RENDER'), context(api))).toBe('failed');
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(calls.at(-1)).toMatchObject({ name: 'fail', body: { error: 'Rendering failed: Asset missing (Asset Error: tex (Material))', framesDone: 0 } });
    expect((calls.at(-1)?.body as { logTail: string }).logTail).toContain('Rendering failed: Asset missing');
  });

  it('a Cinema 4D that finished every frame but does not close is stopped after the grace, and the task is complete (0.17.4)', async () => {
    process.env['FAKE_C4D_MODE'] = 'stuck';
    const { api, calls } = fakeApi();
    const started = Date.now();
    expect(await runTask(task('RENDER'), { ...context(api), exitGraceMs: 300 })).toBe('completed');
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(calls.at(-1)).toMatchObject({ name: 'complete', body: { framesDone: 4 } });
    expect((calls.at(-1)?.body as { files: unknown[] }).files).toHaveLength(8);
  });

  it('fails when a frame has no image, saying which', async () => {
    process.env['FAKE_C4D_MODE'] = 'missing';
    const { api, calls } = fakeApi();
    expect(await runTask(task('RENDER'), context(api))).toBe('failed');
    expect(calls.at(-1)).toMatchObject({ name: 'fail', body: { framesDone: 3 } });
    expect((calls.at(-1)?.body as { error: string }).error).toMatch(/^Commandline finished, but frame 4 has no image/u);
  });

  it('kills Cinema 4D and drops the task, without a word, when the server says stop', async () => {
    process.env['FAKE_C4D_MODE'] = 'hang';
    const { api, calls } = fakeApi({ heartbeat: (count) => (count >= 2 ? { stop: true, reason: 'canceled' } : { stop: false, leaseSeconds: 180 }) });
    const started = Date.now();
    expect(await runTask(task('RENDER'), context(api))).toBe('stopped');
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(names(calls)).toEqual([]);
  });

  it('gives the task back (release) when the agent is stopping', async () => {
    process.env['FAKE_C4D_MODE'] = 'hang';
    const { api, calls } = fakeApi();
    const shutdown = new AbortController();
    setTimeout(() => shutdown.abort(), 500);
    expect(await runTask(task('RENDER'), context(api, shutdown))).toBe('released');
    expect(names(calls)).toEqual(['release']);
  });

  it('gives the task back WITHOUT failing it when the scene does not fit the disk, and skips the job for a while (0.12.0)', async () => {
    const { api, calls } = fakeApi();
    const noRoom = new NoRoomJobs();
    // 1 GB livre: a cena de 5 bytes mais a folga de 10 GB não cabe, e não há cache para apagar.
    const ctx: TaskContext = { ...context(api), noRoom, free: async () => 1024 ** 3 };
    expect(await runTask(task('RENDER'), ctx)).toBe('no-room');
    expect(names(calls)).toEqual(['release']);
    expect(calls.find((call) => call.name === 'release')?.body).toEqual({ reason: 'no-space', detail: 'needs 10.0 GB, 1.0 GB free' });
    expect(noRoom.list()).toEqual(['job-7']);
    expect(runningPids.size).toBe(0);
  });

  it('a machine without a Maxon license gives the render back WITHOUT failing it, gets a free license and goes on (15/12/2026)', async () => {
    process.env['FAKE_C4D_MODE'] = 'license';
    const { api, calls } = fakeApi();
    let asked = 0;
    const license = new LicenseGate(async () => {
      asked += 1;
      return true;
    });
    const started = Date.now();
    expect(await runTask(task('RENDER'), { ...context(api), license })).toBe('released');
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(names(calls)).toEqual(['release']);
    expect(calls.find((call) => call.name === 'release')?.body).toEqual({ reason: 'no-license', detail: 'Error: Invalid License' });
    expect(asked).toBe(1);
    expect(license.waitMs()).toBe(0);
    expect(runningPids.size).toBe(0);
  });

  it('a probe without a Maxon license: back to the queue, and no tasks for a while when the account has no free license (15/12/2026)', async () => {
    process.env['FAKE_C4D_MODE'] = 'license';
    const { api, calls } = fakeApi();
    const license = new LicenseGate(async () => false);
    expect(await runTask(task('PROBE'), { ...context(api), license })).toBe('released');
    expect(calls.find((call) => call.name === 'release')?.body).toEqual({ reason: 'no-license', detail: 'Error: License needs activation. Click here to activate the license..' });
    expect(license.waitMs()).toBeGreaterThan(LICENSE_PAUSE_MS - 5_000);
  });

  it('keeps rendering while the server is down, and drops the result if the task is not ours when it is back (409)', async () => {
    const { api, calls } = fakeApi({
      heartbeat: () => Promise.reject(new AgentNetworkError('down')),
      complete: (count) => (count < 2 ? Promise.reject(new AgentNetworkError('still down')) : Promise.reject(new AgentHttpError(409, 'CONFLICT', 'TASK_NOT_HELD', 'not yours'))),
    });
    expect(await runTask(task('RENDER'), context(api))).toBe('dropped');
    expect(names(calls)).toEqual(['complete', 'complete']);
  });
  it('makes room at the end of the current frame: Cinema 4D dies, the frames done stay, and only their files go (marco 5)', async () => {
    process.env['FAKE_C4D_SLEEP'] = '0.4';
    const { api, calls } = fakeApi({ heartbeat: (count) => ({ stop: false, leaseSeconds: 180, yield: count >= 2 }) });
    const started = Date.now();
    expect(await runTask(task('RENDER', { start: 1, end: 8 }), context(api))).toBe('yielded');
    // O bloco inteiro levaria 3,2 s; cedeu no meio.
    expect(Date.now() - started).toBeLessThan(3200);
    expect(names(calls)).toEqual(['yield']);
    const body = calls.find((call) => call.name === 'yield')?.body as { framesDone: number; files: Array<{ name: string; frame: number | null }> };
    expect(body.framesDone).toBeGreaterThanOrEqual(1);
    expect(body.framesDone).toBeLessThan(8);
    // Os arquivos são só dos frames feitos (a imagem principal e o Cryptomatte de cada um).
    expect(body.files).toHaveLength(body.framesDone * 2);
    expect(body.files.every((file) => file.frame !== null && file.frame <= body.framesDone)).toBe(true);
    // O sinal de vida leva o percentual do frame que roda (as linhas "Progress: 50%" do C4D de mentira).
    expect(calls.filter((call) => call.name === 'heartbeat').some((call) => (call.body as { framePercent?: number | null }).framePercent === 50)).toBe(true);
    // Nada dos frames seguintes ficou na pasta, e nenhum C4D ficou para trás.
    const left = [...(await readdir(join(root, 'work', 'out', 'job-7'))), ...(await readdir(join(root, 'work', 'out', 'job-7', 'AOV')))];
    expect(left.filter((name) => /\d{4}\./u.test(name) && Number(/(\d{4})\./u.exec(name)?.[1]) > body.framesDone)).toEqual([]);
    expect(runningPids.size).toBe(0);
  });

  it('reads a scene beside the render (the probe side), and stops asking when the render ends (marco 5)', async () => {
    process.env['FAKE_C4D_SLEEP'] = '0.3';
    const time = { renderStart: 0, renderEnd: 0 };
    let renderGiven = false;
    let probeGiven = false;
    const probeAsks: number[] = [];
    const { api, calls } = fakeApi({
      claim: (slot) => {
        if (slot === 'probe') {
          probeAsks.push(Date.now());
          if (probeGiven) return null;
          probeGiven = true;
          return task('PROBE', null, 8);
        }
        if (renderGiven) return null;
        renderGiven = true;
        time.renderStart = Date.now();
        return task('RENDER', { start: 1, end: 8 });
      },
      complete: async () => {
        if ((calls.at(-1)?.body as { probe?: unknown }).probe === undefined) time.renderEnd = Date.now();
      },
    });
    api.hello = async () => ({ machine: { id: 'm1', name: 'MAC-TEST', enabled: true }, heartbeatSeconds: 0.2, pollSeconds: 1, leaseSeconds: 180, probeSlot: true, liveFrames: false, renderLanes: 1, maintenance: false, recipes: false, recipeTests: false, recipeSync: false });
    const config: AgentConfig = { ...context(api).config, workDir: join(root, 'agent') };
    const code = await runAgent({
      config,
      install,
      api,
      logger: createLogger({ out: () => undefined, err: () => undefined }),
      platform: 'linux',
      arch: 'x64',
      hostname: 'test',
      probeScript: '# probe',
      gpus: async () => [],
      shutdown: new AbortController().signal,
      exitWhenIdleSeconds: 1,
    });
    expect(code).toBe(0);
    const completes = calls.filter((call) => call.name === 'complete').map((call) => ((call.body as { probe?: unknown }).probe === undefined ? 'render' : 'probe'));
    // O probe (instantâneo) terminou enquanto o render (2,4 s) rodava.
    expect(completes).toEqual(['probe', 'render']);
    // O lado de probe só pede enquanto o render roda: nada no segundo em que o agente ficou parado.
    expect(probeAsks.length).toBeGreaterThan(0);
    expect(probeAsks.every((when) => when >= time.renderStart && when <= time.renderEnd + 500)).toBe(true);
  });

  it('stops everything when an admin asks to update the agent (marco 8), swaps itself and exits with EXIT_UPDATE', async () => {
    const { api } = fakeApi({ claim: () => null });
    api.hello = async () => ({ machine: { id: 'm1', name: 'MAC-TEST', enabled: true }, heartbeatSeconds: 0.2, pollSeconds: 1, leaseSeconds: 180, probeSlot: true, liveFrames: true, renderLanes: 1, maintenance: false, recipes: false, recipeTests: false, recipeSync: false });
    const update = new AbortController();
    setTimeout(() => update.abort(), 300);
    const swaps: string[] = [];
    const code = await runAgent({
      config: { ...context(api).config, workDir: join(root, 'agent') },
      install,
      api,
      logger: createLogger({ out: () => undefined, err: () => undefined }),
      platform: 'linux',
      arch: 'x64',
      hostname: 'test',
      probeScript: '# probe',
      gpus: async () => [],
      shutdown: new AbortController().signal,
      exitWhenIdleSeconds: null,
      update: update.signal,
      selfUpdate: async () => {
        swaps.push('swap');
        return 'rende-agent 9.9.9';
      },
    });
    expect(code).toBe(EXIT_UPDATE);
    expect(swaps).toEqual(['swap']);
  });

  it('sends the machine status after the hello, and on "Restart machine" (marco 9) stops everything and restarts the computer', async () => {
    const { api } = fakeApi({ claim: () => null });
    api.hello = async () => ({ machine: { id: 'm1', name: 'MAC-TEST', enabled: true }, heartbeatSeconds: 0.2, pollSeconds: 1, leaseSeconds: 180, probeSlot: true, liveFrames: true, renderLanes: 1, maintenance: true, recipes: false, recipeTests: false, recipeSync: false });
    const sent: unknown[] = [];
    api.status = async (body) => {
      sent.push(body.telemetry);
      return { update: false, restart: true, clean: null, sendLog: false, release: false };
    };
    const restart = new AbortController();
    const restarts: string[] = [];
    const code = await runAgent({
      config: { ...context(api).config, workDir: join(root, 'agent') },
      install,
      api,
      logger: createLogger({ out: () => undefined, err: () => undefined }),
      platform: 'linux',
      arch: 'x64',
      hostname: 'test',
      probeScript: '# probe',
      gpus: async () => [],
      shutdown: new AbortController().signal,
      exitWhenIdleSeconds: null,
      restart: restart.signal,
      onRestart: () => restart.abort(),
      restartComputer: async () => {
        restarts.push('restart');
      },
      collectTelemetry: async () => ({ gpus: [], cpu: { model: null, cores: 1, usagePct: null }, memory: { totalMB: 1, freeMB: 1 }, disk: { path: '/', totalBytes: null, freeBytes: null }, uptimeSeconds: 1 }),
    });
    expect(code).toBe(EXIT_UPDATE);
    expect(sent).toHaveLength(1);
    expect(restarts).toEqual(['restart']);
  });

  it('on "Shut down" of a cloud machine (marco 11) stops everything, gives the Maxon license back, tells the server and exits with 76', async () => {
    const { api } = fakeApi({ claim: () => null });
    api.hello = async () => ({ machine: { id: 'm1', name: 'CLOUD-01', enabled: true }, heartbeatSeconds: 0.2, pollSeconds: 1, leaseSeconds: 180, probeSlot: true, liveFrames: true, renderLanes: 1, maintenance: true, recipes: false, recipeTests: false, recipeSync: false });
    const sent: unknown[] = [];
    api.status = async (body) => {
      sent.push(body.released ?? null);
      return { update: false, restart: false, clean: null, sendLog: false, release: true };
    };
    const release = new AbortController();
    const releases: string[] = [];
    const code = await runAgent({
      config: { ...context(api).config, workDir: join(root, 'agent') },
      install,
      api,
      logger: createLogger({ out: () => undefined, err: () => undefined }),
      platform: 'linux',
      arch: 'x64',
      hostname: 'test',
      probeScript: '# probe',
      gpus: async () => [],
      shutdown: new AbortController().signal,
      exitWhenIdleSeconds: null,
      restart: new AbortController().signal,
      onRestart: () => undefined,
      release: release.signal,
      onRelease: () => release.abort(),
      releaseLicense: async () => {
        releases.push('release');
      },
      collectTelemetry: async () => ({ gpus: [], cpu: { model: null, cores: 1, usagePct: null }, memory: { totalMB: 1, freeMB: 1 }, disk: { path: '/', totalBytes: null, freeBytes: null }, uptimeSeconds: 1 }),
    });
    expect(code).toBe(EXIT_RELEASED);
    expect(releases).toEqual(['release']);
    // O estado de sempre, e depois o último, com a licença devolvida.
    expect(sent).toEqual([null, { ok: true, message: null }]);
  });

  // ─────────────────────────────── Os frames ao vivo (0.7.0) ───────────────────────────────

  type FrameBody = { frame: number; files: Array<{ name: string; bytes: number; key: string }> };
  type FilesBody = { framesDone: number; files: Array<{ name: string; bytes: number; frame: number | null; key: string | null }> };
  const live = (frames = { start: 1, end: 6 }): ClaimedTask => ({ ...task('RENDER', frames), uploadOutputs: true });

  it('sends each frame as soon as the next one starts, long before the block ends, and never uploads a file twice (0.7.0)', async () => {
    process.env['FAKE_C4D_SLEEP'] = '0.4';
    const bucket = await localBucket();
    try {
      const { api, calls } = liveApi(bucket);
      expect(await runTask(live(), { ...context(api), liveFrames: true })).toBe('completed');
      const frames = calls.filter((call) => call.name === 'frame');
      // O 6º (o último) vai no `complete`: ninguém começou um frame depois dele.
      expect(frames.map((call) => (call.body as FrameBody).frame)).toEqual([1, 2, 3, 4, 5]);
      expect((frames[0]?.body as FrameBody).files).toEqual([
        { name: 'AOV/scene_AOV_Cryptomatte0001.exr', bytes: 3, key: 'frames/job-7/AOV/scene_AOV_Cryptomatte0001.exr' },
        { name: 'scene0001.png', bytes: 3, key: 'frames/job-7/scene0001.png' },
      ]);
      // O frame 1 chegou ao servidor bem antes de o bloco acabar (6 frames de 0,4 s).
      const done = calls.find((call) => call.name === 'complete');
      expect((frames[0]?.at ?? 0) + 1500).toBeLessThan(done?.at ?? 0);
      // O `complete` leva tudo, com as chaves; cada arquivo subiu UMA vez, com o tamanho do disco.
      const body = done?.body as FilesBody;
      expect(body.files).toHaveLength(12);
      expect(body.files.every((file) => file.key === `frames/job-7/${file.name}`)).toBe(true);
      expect(bucket.puts.map((put) => put.key).sort()).toEqual(body.files.map((file) => `frames/job-7/${file.name}`).sort());
      expect(bucket.puts.every((put) => put.bytes === 3)).toBe(true);
    } finally {
      await bucket.close();
    }
  });

  it('a render that dies after some frames: the frames already sent stay sent, then the failure goes (0.7.0)', async () => {
    process.env['FAKE_C4D_MODE'] = 'crash';
    process.env['FAKE_C4D_SLEEP'] = '0.3';
    const bucket = await localBucket();
    try {
      const { api, calls } = liveApi(bucket);
      expect(await runTask(live(), { ...context(api), liveFrames: true })).toBe('failed');
      expect(names(calls)).toEqual(['frame', 'frame', 'frame', 'fail']);
      expect(calls.filter((call) => call.name === 'frame').map((call) => (call.body as FrameBody).frame)).toEqual([1, 2, 3]);
      expect((calls.at(-1)?.body as { error: string }).error).toMatch(/^Commandline exited with code 3/u);
      // Nada do frame que morreu no meio subiu.
      expect(bucket.puts.map((put) => put.key).filter((key) => key.includes('0004'))).toEqual([]);
    } finally {
      await bucket.close();
    }
  });

  it('when the server refuses a frame, the live queue stops and the end of the task sends what is missing (0.7.0)', async () => {
    process.env['FAKE_C4D_SLEEP'] = '0.3';
    const bucket = await localBucket();
    try {
      const { api, calls } = liveApi(bucket, { refuseFrame: 3 });
      expect(await runTask(live(), { ...context(api), liveFrames: true })).toBe('completed');
      expect(calls.filter((call) => call.name === 'frame').map((call) => (call.body as FrameBody).frame)).toEqual([1, 2, 3]);
      const body = calls.find((call) => call.name === 'complete')?.body as FilesBody;
      expect(body.files).toHaveLength(12);
      expect(body.files.every((file) => file.key !== null)).toBe(true);
      expect(bucket.puts).toHaveLength(12);
    } finally {
      await bucket.close();
    }
  });

  it('making room with frames already sent: the yield keeps at least them, with their keys, and nothing goes up twice (0.7.0)', async () => {
    process.env['FAKE_C4D_SLEEP'] = '0.4';
    const bucket = await localBucket();
    try {
      const { api, calls } = liveApi(bucket);
      const beats = { count: 0 };
      api.heartbeat = async (_taskId, framesDone) => {
        beats.count += 1;
        calls.push({ name: 'heartbeat', body: { framesDone } });
        return HeartbeatResponse.parse({ stop: false, leaseSeconds: 180, yield: beats.count >= 4 });
      };
      api.yieldTask = async (_taskId, body) => {
        calls.push({ name: 'yield', body });
        return { ok: true, kept: body.framesDone, requeued: 8 - body.framesDone };
      };
      expect(await runTask(live({ start: 1, end: 8 }), { ...context(api), liveFrames: true })).toBe('yielded');
      const sent = calls.filter((call) => call.name === 'frame').map((call) => (call.body as FrameBody).frame);
      const body = calls.find((call) => call.name === 'yield')?.body as FilesBody;
      expect(sent.length).toBeGreaterThan(0);
      expect(body.framesDone).toBeGreaterThanOrEqual(sent.length);
      expect(body.framesDone).toBeLessThan(8);
      expect(body.files).toHaveLength(body.framesDone * 2);
      expect(body.files.every((file) => file.key === `frames/job-7/${file.name}` && file.frame !== null && file.frame <= body.framesDone)).toBe(true);
      expect(bucket.puts.map((put) => put.key).sort()).toEqual(body.files.map((file) => `frames/job-7/${file.name}`).sort());
      expect(runningPids.size).toBe(0);
    } finally {
      await bucket.close();
    }
  });

  it('without liveFrames in the hello (a 0.6.0 server), everything goes at the end, as before', async () => {
    process.env['FAKE_C4D_SLEEP'] = '0.1';
    const bucket = await localBucket();
    try {
      const { api, calls } = liveApi(bucket);
      expect(await runTask(live(), context(api))).toBe('completed');
      expect(names(calls)).toEqual(['complete']);
      expect(bucket.puts).toHaveLength(12);
    } finally {
      await bucket.close();
    }
  });
  // ─────────────────────────────── As pistas (0.8.0) ───────────────────────────────

  /** Uma tarefa de render do job 7 com os frames `start..end` de `step` em `step`. */
  const block = (id: string, index: number, start: number, end: number, step: number): ClaimedTask => ({
    ...task('RENDER'),
    id,
    index,
    frames: { start, end, step, count: Math.floor((end - start) / step) + 1 },
    uploadOutputs: true,
  });

  it.each(['scene', 'root'])(
    'two lanes render two blocks of the SAME job at once, with interleaved frames: each counts, moves, uploads and reports only its own frames (Cryptomatte in the %s folder, 0.8.0)',
    async (crypto) => {
      process.env['FAKE_C4D_SLEEP'] = '0.3';
      process.env['FAKE_C4D_CRYPTO'] = crypto;
      process.env['FAKE_C4D_FRAMELESS'] = '1';
      const bucket = await localBucket();
      try {
        const { api, calls } = liveApi(bucket);
        const odd = block('lane-a', 1, 1, 7, 2);
        const even = block('lane-b', 2, 2, 8, 2);
        const lanes = await Promise.all([
          runTask(odd, { ...context(api), liveFrames: true, lane: 0, gpus: [0], laneTag: 'lane 0: ' }),
          runTask(even, { ...context(api), liveFrames: true, lane: 1, gpus: [1], laneTag: 'lane 1: ' }),
        ]);
        expect(lanes).toEqual(['completed', 'completed']);

        for (const [held, own] of [
          [odd, [1, 3, 5, 7]],
          [even, [2, 4, 6, 8]],
        ] as const) {
          const mine = calls.filter((call) => call.taskId === held.id);
          // Os frames ao vivo: só os dela, em ordem (o último vai no `complete`).
          expect(mine.filter((call) => call.name === 'frame').map((call) => (call.body as FrameBody).frame)).toEqual(own.slice(0, 3));
          for (const call of mine.filter((item) => item.name === 'frame')) {
            const frame = (call.body as FrameBody).frame;
            expect((call.body as FrameBody).files.map((file) => file.name)).toEqual([`AOV/scene_AOV_Cryptomatte${String(frame).padStart(4, '0')}.exr`, `scene${String(frame).padStart(4, '0')}.png`]);
          }
          // O `complete`: a imagem principal e o Cryptomatte de cada frame DELA, e nada sem frame.
          const body = mine.find((call) => call.name === 'complete')?.body as FilesBody & { timings?: { frames: Array<{ frame: number; redshiftSeconds: number | null }> } };
          expect(body.framesDone).toBe(4);
          expect(body.files.map((file) => file.name).sort()).toEqual(own.flatMap((frame) => [`AOV/scene_AOV_Cryptomatte${String(frame).padStart(4, '0')}.exr`, `scene${String(frame).padStart(4, '0')}.png`]).sort());
          expect(body.files.every((file) => file.key === `frames/job-7/${file.name}`)).toBe(true);
          // Os tempos de cada frame, lidos do log desta pista.
          expect(body.timings?.frames.map((frame) => [frame.frame, frame.redshiftSeconds])).toEqual(own.map((frame) => [frame, 0.1]));
        }
        // As duas renderizaram AO MESMO TEMPO: cada uma registrou um frame antes de a outra terminar.
        const firstFrame = (id: string): number => calls.find((call) => call.name === 'frame' && call.taskId === id)?.at ?? Infinity;
        const done = (id: string): number => calls.find((call) => call.name === 'complete' && call.taskId === id)?.at ?? 0;
        expect(firstFrame('lane-a')).toBeLessThan(done('lane-b'));
        expect(firstFrame('lane-b')).toBeLessThan(done('lane-a'));

        // Cada arquivo subiu UMA vez, e só os 16 dos 8 frames (o arquivo sem frame não tem dono: ficou).
        const keys = bucket.puts.map((put) => put.key).sort();
        expect(keys).toHaveLength(16);
        expect(new Set(keys).size).toBe(16);
        expect(keys.some((key) => key.includes('render-notes') || key.includes('Extra'))).toBe(false);
        // No disco (0.12.0): com tudo no R2, a pasta de frames do job sai quando a última pista
        // termina — e nenhum Cryptomatte ficou esquecido na pasta da cena, que continua no cache.
        await expect(readdir(join(root, 'work', 'out', 'job-7'))).rejects.toThrow(/ENOENT/u);
        const cache = join(root, 'work', 'scenes');
        const [sceneDir] = await readdir(cache);
        expect((await readdir(join(cache, sceneDir ?? ''))).filter((name) => name.includes('Cryptomatte'))).toEqual([]);
        // Cada pista com as GPUs dela no Commandline.
        const log = async (index: number): Promise<string> => readFile(join(root, 'work', 'logs', 'job-7', `task-${index}-attempt-1.log`), 'utf8');
        expect(await log(1)).toContain('-redshift-gpu 0 -oimage');
        expect(await log(2)).toContain('-redshift-gpu 1 -oimage');
        // E o resumo dos tempos no fim do log da tarefa.
        expect(await log(2)).toMatch(/\[rende-agent\] timing \(Redshift log Info\): opening [\d.]+ s; 4 frames/u);
        expect(await log(2)).toContain('[rende-agent] frame 8: ');
        expect(runningPids.size).toBe(0);
      } finally {
        await bucket.close();
      }
    },
  );

  it('one lane alone still reports the file without a frame number, as before (0.8.0)', async () => {
    process.env['FAKE_C4D_FRAMELESS'] = '1';
    process.env['FAKE_C4D_CRYPTO'] = 'scene';
    const { api, calls } = fakeApi();
    expect(await runTask(task('RENDER'), context(api))).toBe('completed');
    const body = calls.find((call) => call.name === 'complete')?.body as FilesBody;
    expect(body.files.map((file) => file.name)).toEqual(expect.arrayContaining(['AOV/scene_AOV_Extra.exr', 'render-notes.txt', 'AOV/scene_AOV_Cryptomatte0004.exr']));
  });

  /** O `runAgent` com duas tarefas de render do mesmo job e um servidor que aceita `renderLanes` pistas. */
  async function runLanes(serverLanes: number) {
    process.env['FAKE_C4D_SLEEP'] = '0.3';
    const given = [block('lane-a', 1, 1, 7, 2), block('lane-b', 2, 2, 8, 2)].map((item) => ({ ...item, uploadOutputs: false }));
    const claims: Array<{ slot: ClaimSlot; lane: number; taskId: string | null; at: number }> = [];
    const { api, calls } = fakeApi({
      claim: () => null,
    });
    api.claim = async (slot = 'render', lane = 0) => {
      const next = slot === 'render' ? (given.shift() ?? null) : null;
      claims.push({ slot, lane, taskId: next?.id ?? null, at: Date.now() });
      return next;
    };
    let hello: { renderLanes?: number } = {};
    api.hello = async (body) => {
      hello = body;
      return { machine: { id: 'm1', name: 'VM-TEST', enabled: true }, heartbeatSeconds: 0.2, pollSeconds: 0.3, leaseSeconds: 180, probeSlot: true, liveFrames: false, renderLanes: Math.min(serverLanes, body.renderLanes ?? 1), maintenance: false, recipes: false, recipeTests: false, recipeSync: false };
    };
    const config: AgentConfig = { ...context(api).config, workDir: join(root, 'agent'), renderLanes: 2 };
    const code = await runAgent({
      config,
      install,
      api,
      logger: createLogger({ out: () => undefined, err: () => undefined }),
      platform: 'linux',
      arch: 'x64',
      hostname: 'test',
      probeScript: '# probe',
      gpus: async () => ['NVIDIA RTX 6000 Ada Generation', 'NVIDIA RTX 6000 Ada Generation'],
      shutdown: new AbortController().signal,
      exitWhenIdleSeconds: 1,
    });
    const log = async (index: number): Promise<string> => readFile(join(root, 'agent', 'logs', 'job-7', `task-${index}-attempt-1.log`), 'utf8');
    return { code, hello, claims, calls, log };
  }

  it('runs two lanes at once: the hello says 2, each lane claims with its number and renders with its GPUs (0.8.0)', async () => {
    const { code, hello, claims, calls, log } = await runLanes(2);
    expect(code).toBe(0);
    expect(hello.renderLanes).toBe(2);
    const renders = claims.filter((claim) => claim.slot === 'render');
    expect(new Set(renders.map((claim) => claim.lane))).toEqual(new Set([0, 1]));
    const got = renders.filter((claim) => claim.taskId !== null);
    expect(got).toHaveLength(2);
    // A pista que pegou cada tarefa rodou o Commandline com a GPU dela, e as duas ao mesmo tempo.
    for (const claim of got) expect(await log(claim.taskId === 'lane-a' ? 1 : 2)).toContain(`-redshift-gpu ${claim.lane} -oimage`);
    expect(new Set(got.map((claim) => claim.lane)).size).toBe(2);
    const firstDone = Math.min(...calls.filter((call) => call.name === 'complete').map((call) => call.at ?? Infinity));
    expect(Math.max(...got.map((claim) => claim.at))).toBeLessThan(firstDone);
    expect(calls.filter((call) => call.name === 'complete')).toHaveLength(2);
    // O lado de probe pediu enquanto as pistas renderizavam.
    expect(claims.some((claim) => claim.slot === 'probe')).toBe(true);
  });

  it('with a server that takes one lane (before 0.8.0), runs one lane with every GPU (no -redshift-gpu)', async () => {
    const { code, claims, calls, log } = await runLanes(1);
    expect(code).toBe(0);
    expect(claims.filter((claim) => claim.slot === 'render').every((claim) => claim.lane === 0)).toBe(true);
    expect(calls.filter((call) => call.name === 'complete')).toHaveLength(2);
    expect(await log(1)).not.toContain('-redshift-gpu');
    expect(await log(2)).not.toContain('-redshift-gpu');
  });
});
