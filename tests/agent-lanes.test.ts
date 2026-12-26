/**
 * AS PISTAS (0.8.0, `agent/lanes.ts`): quantas pistas e com quais GPUs (as GPUs divididas por igual,
 * os grupos à mão, o Mac sem `-redshift-gpu`), a linha do `Commandline` de cada pista, a
 * configuração (`renderLanes`, `gpuGroups`, `redshiftLog`) e as pastas divididas entre as pistas.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { commandlineArgs, renderLaunch, type C4dInstall } from '../agent/c4d';
import { ConfigError, describeConfig, loadConfig, parseArgs, parseGpuGroups, type ConfigSources } from '../agent/config';
import { describeLanes, planLanes, SharedFolders, splitGpus } from '../agent/lanes';
import { mintMachineToken } from '../src/lib/agent/token';

const TOKEN = mintMachineToken().token;

function failure(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return (error as Error).message;
  }
  throw new Error('expected a ConfigError');
}

describe('planLanes — how many lanes, and which GPUs each one gets', () => {
  it('splits the GPUs evenly, in order: 4 → 0,1 and 2,3; 2 → 0 and 1', () => {
    expect(planLanes({ platform: 'linux', renderLanes: 2, gpuGroups: null, gpuCount: 4 })).toEqual({
      lanes: [
        { index: 0, gpus: [0, 1] },
        { index: 1, gpus: [2, 3] },
      ],
      warnings: [],
    });
    expect(planLanes({ platform: 'win32', renderLanes: 2, gpuGroups: null, gpuCount: 2 }).lanes).toEqual([
      { index: 0, gpus: [0] },
      { index: 1, gpus: [1] },
    ]);
    // Desigual: a primeira pista leva a GPU a mais, com um aviso.
    const uneven = planLanes({ platform: 'linux', renderLanes: 2, gpuGroups: null, gpuCount: 3 });
    expect(uneven.lanes.map((lane) => lane.gpus)).toEqual([[0, 1], [2]]);
    expect(uneven.warnings[0]).toMatch(/do not split evenly/u);
    expect(splitGpus(8, 3)).toEqual([[0, 1, 2], [3, 4, 5], [6, 7]]);
  });

  it('one lane without groups: no GPU flag (Redshift uses its own device list, as before)', () => {
    expect(planLanes({ platform: 'linux', renderLanes: 1, gpuGroups: null, gpuCount: 4 })).toEqual({ lanes: [{ index: 0, gpus: [] }], warnings: [] });
    expect(describeLanes([{ index: 0, gpus: [] }])).toBe('1 render lane');
  });

  it('takes the groups by hand, and checks them against the GPUs found', () => {
    expect(planLanes({ platform: 'linux', renderLanes: 2, gpuGroups: [[0, 2], [1, 3]], gpuCount: 4 }).lanes).toEqual([
      { index: 0, gpus: [0, 2] },
      { index: 1, gpus: [1, 3] },
    ]);
    expect(failure(() => planLanes({ platform: 'linux', renderLanes: 2, gpuGroups: [[0], [2]], gpuCount: 2 }))).toMatch(/uses GPU 2, but this machine has 2 GPUs \(0-1\)/u);
    // Sem GPU achada (o nvidia-smi não respondeu): usa os grupos, avisando.
    const unchecked = planLanes({ platform: 'win32', renderLanes: 2, gpuGroups: [[0], [1]], gpuCount: 0 });
    expect(unchecked.lanes).toHaveLength(2);
    expect(unchecked.warnings[0]).toMatch(/no GPU was found to check gpuGroups/u);
  });

  it('refuses more lanes than GPUs, and lanes with no GPU found to split', () => {
    expect(failure(() => planLanes({ platform: 'linux', renderLanes: 2, gpuGroups: null, gpuCount: 1 }))).toMatch(/has 1 GPU: each lane needs at least one/u);
    expect(failure(() => planLanes({ platform: 'win32', renderLanes: 2, gpuGroups: null, gpuCount: 0 }))).toMatch(/no GPU was found to split.*gpuGroups/u);
  });

  it('on macOS (Metal), lanes without GPU flags, so the mechanics can be tested on a Mac', () => {
    expect(planLanes({ platform: 'darwin', renderLanes: 2, gpuGroups: null, gpuCount: 1 })).toEqual({
      lanes: [
        { index: 0, gpus: [] },
        { index: 1, gpus: [] },
      ],
      warnings: [],
    });
    const ignored = planLanes({ platform: 'darwin', renderLanes: 2, gpuGroups: [[0], [1]], gpuCount: 1 });
    expect(ignored.lanes.every((lane) => lane.gpus.length === 0)).toBe(true);
    expect(ignored.warnings[0]).toMatch(/ignored on macOS/u);
    expect(describeLanes(ignored.lanes)).toBe('2 render lanes (lane 0: no GPU flag; lane 1: no GPU flag)');
  });
});

describe('the Commandline of each lane', () => {
  const LINUX: C4dInstall = { platform: 'linux', dir: '/opt/maxon/cinema4dr2026.400', binDir: '/opt/maxon/cinema4dr2026.400/bin', commandline: '/opt/maxon/cinema4dr2026.400/bin/Commandline', c4dpy: '/opt/maxon/cinema4dr2026.400/bin/c4dpy', version: '2026.4' };
  const target = { scene: '/w/scenes/abc/shot.c4d', start: 1, end: 10, step: 1, take: null, outDir: '/w/out/job-12', base: 'shot' };

  it('passes one -redshift-gpu per GPU, after the take and before -oimage (as the Deadline plugin did)', () => {
    expect(commandlineArgs('linux', { ...target, take: 'Wide', gpus: [2, 3] })).toEqual([
      '-nogui',
      '-noopengl',
      '-render',
      '/w/scenes/abc/shot.c4d',
      '-frame',
      '1',
      '10',
      '1',
      '-take',
      'Wide',
      '-redshift-gpu',
      '2',
      '-redshift-gpu',
      '3',
      '-oimage',
      '/w/out/job-12/shot',
      '-omultipass',
      '/w/out/job-12/AOV/shot_AOV',
      '-redshift-log-console',
      'Info',
    ]);
    expect(renderLaunch(LINUX, { ...target, gpus: [0, 1], redshiftLog: 'Debug' }, 'x64').args.slice(3)).toEqual(commandlineArgs('linux', { ...target, gpus: [0, 1], redshiftLog: 'Debug' }));
    const windows = { ...target, scene: 'C:\\w\\shot.c4d', outDir: 'C:\\w\\out\\job-12', gpus: [1], redshiftLog: 'Debug' };
    expect(commandlineArgs('win32', windows)).toEqual([
      '-nogui',
      '-noopengl',
      '-render',
      'C:\\w\\shot.c4d',
      '-frame',
      '1',
      '10',
      '1',
      '-redshift-gpu',
      '1',
      '-oimage',
      'C:\\w\\out\\job-12\\shot',
      '-omultipass',
      'C:\\w\\out\\job-12\\AOV\\shot_AOV',
      '-redshift-log-console',
      'Debug',
    ]);
    // Sem GPUs (uma pista, ou o Mac): nenhum `-redshift-gpu`.
    expect(commandlineArgs('darwin', target)).not.toContain('-redshift-gpu');
  });
});

describe('the lane settings', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'rende-lanes-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  function sources(overrides: Partial<ConfigSources> = {}): ConfigSources {
    return { cli: parseArgs([]), env: { RENDE_AGENT_TOKEN: TOKEN, RENDE_SERVER_URL: 'https://render.example.com' }, platform: 'linux', home: '/home/x', cwd: dir, executablePath: '/usr/bin/bun', ...overrides };
  }

  it('defaults to one lane, no groups and the Info log (as before)', () => {
    expect(loadConfig(sources())).toMatchObject({ renderLanes: 1, gpuGroups: null, redshiftLog: 'Info' });
  });

  it('reads renderLanes, gpuGroups and redshiftLog from the file and the environment', async () => {
    const file = join(dir, 'rende-agent.json');
    await writeFile(file, JSON.stringify({ renderLanes: 2, redshiftLog: 'Debug' }));
    const fromFile = loadConfig(sources({ cli: parseArgs(['--config', file]) }));
    expect(fromFile).toMatchObject({ renderLanes: 2, gpuGroups: null, redshiftLog: 'Debug' });
    expect(describeConfig(fromFile)).toEqual(expect.arrayContaining(['render lanes  2 (the GPUs split evenly)', 'redshift log  Debug (profiling: the time of each phase of each frame)']));

    await writeFile(file, JSON.stringify({ gpuGroups: [[0, 1], [2, 3]] }));
    // Os grupos dizem as pistas sozinhos.
    expect(loadConfig(sources({ cli: parseArgs(['--config', file]) }))).toMatchObject({ renderLanes: 2, gpuGroups: [[0, 1], [2, 3]] });
    const env = loadConfig(sources({ env: { RENDE_AGENT_TOKEN: TOKEN, RENDE_SERVER_URL: 'https://render.example.com', RENDE_GPU_GROUPS: '0,1;2,3', RENDE_REDSHIFT_LOG: 'debug' } }));
    expect(env).toMatchObject({ renderLanes: 2, gpuGroups: [[0, 1], [2, 3]], redshiftLog: 'Debug' });
    expect(describeConfig(env)).toContain('render lanes  2 (GPUs 0,1 | 2,3)');
    expect(parseGpuGroups('[[0],[1]]', 'x')).toEqual([[0], [1]]);
  });

  it('refuses groups that do not match the lanes, a GPU in two lanes, and nonsense', () => {
    const env = (extra: Record<string, string>) => sources({ env: { RENDE_AGENT_TOKEN: TOKEN, RENDE_SERVER_URL: 'https://render.example.com', ...extra } });
    expect(failure(() => loadConfig(env({ RENDE_RENDER_LANES: '3', RENDE_GPU_GROUPS: '0,1;2,3' })))).toMatch(/renderLanes is 3, but gpuGroups has 2 groups/u);
    expect(failure(() => loadConfig(env({ RENDE_GPU_GROUPS: '0,1;1,2' })))).toMatch(/puts GPU 1 in two lanes/u);
    expect(failure(() => loadConfig(env({ RENDE_GPU_GROUPS: '0,,1' })))).toMatch(/RENDE_GPU_GROUPS is not valid/u);
    expect(failure(() => loadConfig(env({ RENDE_GPU_GROUPS: '[[0],' })))).toMatch(/RENDE_GPU_GROUPS is not valid/u);
    expect(failure(() => loadConfig(env({ RENDE_RENDER_LANES: '0' })))).toMatch(/whole number from 1 to 8/u);
    expect(failure(() => loadConfig(env({ RENDE_RENDER_LANES: '9' })))).toMatch(/whole number from 1 to 8/u);
    expect(failure(() => loadConfig(env({ RENDE_REDSHIFT_LOG: 'Verbose' })))).toMatch(/Info or Debug/u);
  });
});

describe('SharedFolders — the folders two lanes use at the same time', () => {
  it('marks both tasks when they share a folder, and only them', () => {
    const folders = new SharedFolders();
    const a = folders.enter(['/out/job-1', '/scenes/x']);
    expect(a.shared).toBe(false);
    const other = folders.enter(['/out/job-2', '/scenes/y']);
    expect(other.shared).toBe(false);
    // Outro bloco do job 1: as duas ficam marcadas, e continuam marcadas depois que uma sai.
    const b = folders.enter(['/out/job-1', '/scenes/x']);
    expect(a.shared).toBe(true);
    expect(b.shared).toBe(true);
    b.leave();
    expect(a.shared).toBe(true);
    a.leave();
    // Depois que as duas saíram, a próxima tarefa do job 1 tem as pastas só para ela.
    const c = folders.enter(['/out/job-1', '/scenes/x']);
    expect(c.shared).toBe(false);
    // A mesma cena (dois jobs com a mesma cópia no cache) também conta.
    const d = folders.enter(['/out/job-3', '/scenes/y']);
    expect(d.shared).toBe(true);
    expect(other.shared).toBe(true);
    c.leave();
    d.leave();
    other.leave();
  });
});
