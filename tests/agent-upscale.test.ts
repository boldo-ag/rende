/**
 * O UPSCALE NO AGENTE (marco 10): o motor (`agent/upscayl.ts`: baixar, conferir o SHA-256, extrair,
 * guardar em cache) e a tarefa (`runTask` com uma tarefa UPSCALE e um upscayl-bin de mentira, que
 * copia as imagens e imprime o progresso como o de verdade): as saídas com o nome certo, o bloco
 * menor quando o automático falha, e a falha depois dos três.
 */
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ClaimedTask, CompleteRequestInput, FailRequestInput } from '../src/lib/agent/protocol';
import type { AgentApi } from '../agent/api';
import type { C4dInstall } from '../agent/c4d';
import type { AgentConfig } from '../agent/config';
import { createLogger } from '../agent/logger';
import { runTask, upscaledOutputName, upscaylArgs, type TaskContext } from '../agent/task';
import { ensureUpscayl, UPSCAYL_VERSION, UpscaylError, vulkanEnv } from '../agent/upscayl';

import { makeZip } from './support/zip-writer';

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'rende-upscale-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const sha = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');

describe('the upscayl-bin command line', () => {
  it('is the one the old farm used, with the GPUs of the lane', () => {
    const engine = { binary: '/x/upscayl-bin', modelsDir: '/x/models' };
    expect(upscaylArgs({ inDir: '/in', outDir: '/out', scale: 2, tile: 0, engine, model: 'remacri-4x', gpus: [] })).toEqual(['-i', '/in', '-o', '/out', '-s', '2', '-t', '0', '-m', '/x/models', '-n', 'remacri-4x', '-j', '1:2:2', '-f', 'png']);
    expect(upscaylArgs({ inDir: '/in', outDir: '/out', scale: 4, tile: 256, engine, model: 'remacri-4x', gpus: [1] })).toContain('-g');
    expect(upscaylArgs({ inDir: '/in', outDir: '/out', scale: 4, tile: 256, engine, model: 'remacri-4x', gpus: [0, 1] }).join(' ')).toContain('-t 256,256 -m /x/models -n remacri-4x -j 1:2,2:2 -f png -g 0,1');
    expect(upscaledOutputName('shot0001.jpg')).toBe('shot0001.png');
    expect(upscaledOutputName('a.b.webp')).toBe('a.b.png');
  });
});

describe('the Vulkan devices the upscaler sees', () => {
  it('are only the NVIDIA cards on Linux, so -g never lands on the processor', async () => {
    const icd = join(root, 'nvidia_icd.json');
    expect(await vulkanEnv('linux', [icd])).toEqual({});
    await writeFile(icd, '{}');
    expect(await vulkanEnv('linux', [join(root, 'nope.json'), icd])).toEqual({ VK_ICD_FILENAMES: icd, VK_DRIVER_FILES: icd });
    expect(await vulkanEnv('win32', [icd])).toEqual({});
  });
});

describe('the upscaler engine', () => {
  let server: Server;
  let base: string;
  const served: string[] = [];
  const binary = '#!/bin/sh\necho upscayl\n';
  const zip = makeZip([
    { name: `upscayl-bin-${UPSCAYL_VERSION}-linux/upscayl-bin`, data: new TextEncoder().encode(binary) },
    { name: `upscayl-bin-${UPSCAYL_VERSION}-linux/README.md`, data: new TextEncoder().encode('readme') },
  ]);
  const files: Record<string, Uint8Array> = {
    [`/release/upscayl-bin-${UPSCAYL_VERSION}-linux.zip`]: zip,
    '/models/remacri-4x.param': new TextEncoder().encode('param'),
    '/models/remacri-4x.bin': new TextEncoder().encode('weights'),
  };

  beforeEach(async () => {
    served.length = 0;
    server = createServer((request, response) => {
      const body = files[request.url ?? ''];
      served.push(request.url ?? '');
      if (body === undefined) {
        response.writeHead(404).end();
        return;
      }
      response.writeHead(200, { 'content-length': body.length }).end(Buffer.from(body));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  const options = (zipSha: string) => ({
    workDir: root,
    platform: 'linux' as const,
    model: 'remacri-4x' as const,
    releaseUrl: `${base}/release`,
    modelsUrl: `${base}/models`,
    builds: {
      win32: { zip: 'x.zip', sha256: 'x', binary: 'x' },
      darwin: { zip: 'x.zip', sha256: 'x', binary: 'x' },
      linux: { zip: `upscayl-bin-${UPSCAYL_VERSION}-linux.zip`, sha256: zipSha, binary: `upscayl-bin-${UPSCAYL_VERSION}-linux/upscayl-bin` },
    },
    modelFiles: { 'remacri-4x': { param: sha('param'), bin: sha('weights') } },
  });

  it('downloads it once, checks every file and keeps it in the cache', async () => {
    const engine = await ensureUpscayl(options(sha(zip)));
    expect(engine.binary).toBe(join(root, 'upscayl', UPSCAYL_VERSION, `upscayl-bin-${UPSCAYL_VERSION}-linux`, 'upscayl-bin'));
    expect(await readFile(engine.binary, 'utf8')).toBe(binary);
    expect((await stat(engine.binary)).mode & 0o111).not.toBe(0);
    expect(await readFile(join(engine.modelsDir, 'remacri-4x.bin'), 'utf8')).toBe('weights');
    expect(served).toHaveLength(3);
    // A segunda vez: nada baixa.
    await ensureUpscayl(options(sha(zip)));
    expect(served).toHaveLength(3);
  });

  it('refuses a file that does not match its checksum, and installs nothing', async () => {
    const error = await ensureUpscayl(options('0'.repeat(64))).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(UpscaylError);
    expect((error as Error).message).toMatch(/does not match its checksum/u);
    expect(await stat(join(root, 'upscayl', UPSCAYL_VERSION)).catch(() => null)).toBeNull();
  });
});

/**
 * Um upscayl-bin de mentira (bash): copia cada imagem da pasta de entrada para a de saída em PNG e
 * imprime o progresso como o de verdade. `FAKE_UP_FAIL` = os blocos (`-t`) que falham ("0", "0,256",
 * "all"); o bloco usado fica em `tiles.txt`.
 */
const FAKE_UPSCAYL = `#!/bin/bash
in=""; out=""; tile=""
while [ $# -gt 0 ]; do
  case "$1" in
    -i) in=$2; shift 2 ;;
    -o) out=$2; shift 2 ;;
    -t) tile=$2; shift 2 ;;
    *) shift ;;
  esac
done
echo "$tile" >> "$(dirname "$in")/../tiles.txt"
case ",\${FAKE_UP_FAIL:-}," in *",$tile,"*|*",all,"*) echo "vkAllocateMemory failed"; exit 255 ;; esac
for f in "$in"/*; do
  name=$(basename "$f"); base="\${name%.*}"
  echo "0.00%"; echo "50.00%"
  cp "$f" "$out/$base.png"
  echo "100.00%"; echo "🙌 Upscayled Successfully!"
done
`;

describe.skipIf(process.platform === 'win32')('an upscale task', () => {
  let previous: string | undefined;

  beforeEach(async () => {
    previous = process.env['FAKE_UP_FAIL'];
    const dir = join(root, 'work', 'upscayl', UPSCAYL_VERSION);
    const bin = join(dir, `upscayl-bin-${UPSCAYL_VERSION}-linux`);
    await mkdir(bin, { recursive: true });
    await mkdir(join(dir, 'models'), { recursive: true });
    await writeFile(join(bin, 'upscayl-bin'), FAKE_UPSCAYL);
    await chmod(join(bin, 'upscayl-bin'), 0o755);
    await writeFile(join(dir, '.ready-remacri-4x'), 'ok\n');
    // As imagens que o render deixou na pasta do job (o dev sem bucket: a tarefa as pega dali).
    const jobDir = join(root, 'work', 'out', 'job-7');
    await mkdir(jobDir, { recursive: true });
    for (const frame of [1, 2, 3]) await writeFile(join(jobDir, `shot000${frame}.png`), `png ${frame}`);
  });

  afterEach(() => {
    if (previous === undefined) delete process.env['FAKE_UP_FAIL'];
    else process.env['FAKE_UP_FAIL'] = previous;
  });

  const calls: { name: string; body: unknown }[] = [];
  const api: AgentApi = {
    hello: () => Promise.reject(new Error('not here')),
    claim: async () => null,
    heartbeat: async () => ({ stop: false, leaseSeconds: 180, yield: false, update: false }),
    complete: async (_taskId, body: CompleteRequestInput) => {
      calls.push({ name: 'complete', body });
      return { ok: true };
    },
    fail: async (_taskId, body: FailRequestInput) => {
      calls.push({ name: 'fail', body });
      return { ok: true, final: false };
    },
    release: async () => ({ ok: true }),
    yieldTask: () => Promise.reject(new Error('not here')),
    uploadUrls: () => Promise.reject(new Error('not here')),
    saveFrame: () => Promise.reject(new Error('not here')),
  };

  function context(): TaskContext {
    const config: AgentConfig = {
      serverUrl: 'http://localhost:3005',
      token: 'unused',
      tokenSource: 'test',
      workDir: join(root, 'work'),
      c4dDir: null,
      allowLocalScenes: true,
      noProgressMinutes: 45,
      renderLanes: 1,
      gpuGroups: null,
      redshiftLog: 'Info',
      configFile: null,
      dev: true,
    };
    const install: C4dInstall = { platform: 'linux', dir: root, binDir: root, commandline: join(root, 'Commandline'), c4dpy: join(root, 'c4dpy'), version: '2026.4' };
    return { api, config, install, arch: 'x64', logger: createLogger({ out: () => undefined, err: () => undefined }), probeScript: join(root, 'probe.py'), heartbeatSeconds: 0.2, shutdown: new AbortController().signal, gpus: [1] };
  }

  const task: ClaimedTask = {
    id: 'task-up-7',
    kind: 'UPSCALE',
    index: 3,
    attempt: 1,
    frames: { start: 1, end: 3, step: 1, count: 3 },
    job: { id: 'job-7', number: 7, name: 'Comet', scene: { file: 'scene.c4d', key: 'file:/nowhere/scene.c4d', bytes: 5, hash: null, url: null }, take: null, takeInName: false, c4dVersion: '2026.4' },
    recipe: null,
    uploadOutputs: false,
    upscale: {
      scale: 2,
      model: 'remacri-4x',
      outputPrefix: 'upscaled/',
      fromScene: false,
      inputs: [1, 2, 3].map((frame) => ({ name: `shot000${frame}.png`, frame, url: null })),
    },
  };

  it('upscales the main images without downloading the scene, and reports them in upscaled/', async () => {
    calls.length = 0;
    expect(await runTask(task, context())).toBe('completed');
    const body = calls.find((call) => call.name === 'complete')?.body as CompleteRequestInput;
    expect(body.framesDone).toBe(3);
    expect(body.files?.map((file) => [file.name, file.frame, file.key])).toEqual([
      ['upscaled/shot0001.png', 1, null],
      ['upscaled/shot0002.png', 2, null],
      ['upscaled/shot0003.png', 3, null],
    ]);
    // Sem bucket (dev): as saídas ficam na pasta do job, ao lado dos originais.
    expect(await readFile(join(root, 'work', 'out', 'job-7', 'upscaled', 'shot0002.png'), 'utf8')).toBe('png 2');
    expect(await readFile(join(root, 'work', 'out', 'job-7', 'shot0002.png'), 'utf8')).toBe('png 2');
    // A pasta da tarefa sai no fim.
    expect(await stat(join(root, 'work', 'upscale', 'task-task-up-7')).catch(() => null)).toBeNull();
  });

  it('tries a smaller tile when the automatic one fails (memory, Vulkan)', async () => {
    calls.length = 0;
    process.env['FAKE_UP_FAIL'] = '0';
    expect(await runTask(task, context())).toBe('completed');
    expect(calls.map((call) => call.name)).toEqual(['complete']);
  });

  it('fails after the three tiles, with the last line of the upscaler', async () => {
    calls.length = 0;
    process.env['FAKE_UP_FAIL'] = 'all';
    expect(await runTask(task, context())).toBe('failed');
    const body = calls.find((call) => call.name === 'fail')?.body as FailRequestInput;
    expect(body.error).toMatch(/upscayl-bin exited with code 255\. Last line: vkAllocateMemory failed \(tried tiles auto, 256, 128\)\./u);
  });

  it('fails with the sentence when an image is not anywhere', async () => {
    calls.length = 0;
    const missing: ClaimedTask = { ...task, upscale: { ...(task.upscale as NonNullable<ClaimedTask['upscale']>), inputs: [{ name: 'shot0099.png', frame: 99, url: null }] } };
    expect(await runTask(missing, context())).toBe('failed');
    expect((calls.find((call) => call.name === 'fail')?.body as FailRequestInput).error).toMatch(/shot0099\.png without a download link, and it is not on this machine/u);
  });
});
