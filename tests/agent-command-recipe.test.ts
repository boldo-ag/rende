/**
 * UMA RECEITA DE COMANDO DE PONTA A PONTA (26/12/2026): o `runTask` com um programa de mentira. O frame que sai, o erro da
 * máquina (`node_error`: volta para a fila sem contar falha) e o erro da cena (`error`: conta).
 */
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { AgentApi } from '../agent/api';
import { noC4d } from '../agent/c4d';
import type { AgentConfig } from '../agent/config';
import { FarmRecipes } from '../agent/farm-recipes';
import { createLogger } from '../agent/logger';
import { runTask, type TaskContext } from '../agent/task';
import { HeartbeatResponse, type ClaimedTask } from '../src/lib/agent/protocol';

const RECIPE = `id: tiny-engine
name: Tiny Engine
version: 1
adapter: command
scene: [.c4d]
detect:
  executable:
    linux: ["tiny"]
    darwin: ["tiny"]
render:
  command: ["{exe}", "{scene}", "{frame}", "{out_dir}/{out_base}"]
log:
  frame_started: '^Frame (\\d+)'
  frame_done: '^Saved '
  error: ['Scene error:']
  node_error: ['out of memory']
outputs: "{out_dir}/{out_base}*.png"
`;

const FAKE_ENGINE = `#!/bin/bash
echo "Frame $2"
if [ "$FAKE_ENGINE_MODE" = "node" ]; then echo "GPU out of memory"; sleep 5; exit 4; fi
if [ "$FAKE_ENGINE_MODE" = "scene" ]; then echo "Scene error: no camera"; sleep 5; exit 5; fi
printf 'png' > "$(printf '%s%04d.png' "$3" "$2")"
echo "Saved frame $2"
`;

describe.skipIf(process.platform === 'win32')('runTask with a command recipe', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'rende-command-recipe-'));
    await writeFile(join(root, 'tiny'), FAKE_ENGINE);
    await chmod(join(root, 'tiny'), 0o755);
    await mkdir(join(root, 'artist'));
    await writeFile(join(root, 'artist', 'shot.c4d'), 'scene');
  });

  afterEach(async () => {
    delete process.env['FAKE_ENGINE_MODE'];
    await rm(root, { recursive: true, force: true });
  });

  async function render(mode: string): Promise<{ outcome: string; calls: { name: string; body: unknown }[] }> {
    process.env['FAKE_ENGINE_MODE'] = mode;
    const calls: { name: string; body: unknown }[] = [];
    const no = () => Promise.reject(new Error('not in this test'));
    const api: AgentApi = {
      hello: no,
      claim: async () => null,
      heartbeat: async () => HeartbeatResponse.parse({ stop: false, leaseSeconds: 180 }),
      complete: async (_id, body) => (calls.push({ name: 'complete', body }), { ok: true }),
      fail: async (_id, body) => (calls.push({ name: 'fail', body }), { ok: true, final: false }),
      release: async (_id, body) => (calls.push({ name: 'release', body }), { ok: true }),
      yieldTask: no,
      uploadUrls: no,
      saveFrame: no,
    };
    const logger = createLogger({ out: () => undefined, err: () => undefined });
    const farm = new FarmRecipes({
      api: { recipes: async () => ({ recipes: [{ id: 'tiny-engine', version: 1, adapter: 'command', yaml: RECIPE }] }) },
      logger,
      find: async () => ({ found: true, exe: join(root, 'tiny'), version: '1.0', looked: [], note: null }),
      hasC4d: false,
    });
    await farm.refresh();
    const config = { serverUrl: 'http://localhost:3005', token: 'unused', tokenSource: 'test', workDir: join(root, 'work'), allowLocalScenes: true, noProgressMinutes: 45, renderLanes: 1, gpuGroups: null, redshiftLog: 'Info', configFile: null, dev: true } as unknown as AgentConfig;
    const ctx: TaskContext = { api, config, install: noC4d('linux'), arch: 'x64', logger, probeScript: join(root, 'probe.py'), heartbeatSeconds: 0.2, shutdown: new AbortController().signal, farm, gpus: [] };
    const task = {
      id: 'task-1',
      kind: 'RENDER',
      index: 1,
      attempt: 1,
      frames: { start: 7, end: 7, step: 1, count: 1 },
      job: { id: 'job-7', number: 7, name: 'Shot', scene: { file: 'shot.c4d', key: `file:${join(root, 'artist', 'shot.c4d')}`, bytes: 5, hash: null, url: null }, take: null, takeInName: false, c4dVersion: '2026.4', renderer: 'REDSHIFT' },
      recipe: { id: 'tiny-engine', version: 1, yaml: RECIPE },
      uploadOutputs: false,
      upscale: null,
    } as unknown as ClaimedTask;
    return { outcome: await runTask(task, ctx), calls };
  }

  it('renders the frame and tells its file', async () => {
    const { outcome, calls } = await render('ok');
    expect(outcome).toBe('completed');
    const body = calls[0]?.body as { framesDone: number; files: { name: string }[] };
    expect(body.framesDone).toBe(1);
    expect(body.files.map((file) => file.name)).toEqual(['shot0007.png']);
  });

  it('gives a machine error back without a failure', async () => {
    const { outcome, calls } = await render('node');
    expect(outcome).toBe('released');
    expect(calls).toEqual([{ name: 'release', body: { reason: 'node-error', detail: 'GPU out of memory' } }]);
  });

  it('counts a scene error as a failure', async () => {
    const { outcome, calls } = await render('scene');
    expect(outcome).toBe('failed');
    expect(calls[0]).toMatchObject({ name: 'fail', body: { error: expect.stringContaining('Scene error: no camera') as string } });
  });
});
