/**
 * O teste de receita no agente (21/12/2026, etapa 4): procurar o programa, renderizar 1 frame com um programa de
 * mentira (o adaptador `command`) e com o `Commandline` de mentira (o `c4d`), e contar o que bateu no log.
 */

import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ClaimedTest } from '../src/lib/agent/protocol';
import type { AgentApi } from '../agent/api';
import type { C4dInstall } from '../agent/c4d';
import type { AgentConfig } from '../agent/config';
import { createLogger } from '../agent/logger';
import { findProgram, globToRegExp, LogMatches, runRecipeTest, testRecipe } from '../agent/recipe-test';
import { REDSHIFT_RECIPE, rulesFor } from '../agent/recipe';
import type { TaskContext } from '../agent/task';
import { validateRecipe } from '../src/lib/recipes/validate';

const FAKE_RENDERER = `#!/bin/sh
if [ "$1" = "--version" ]; then echo "fake 1.2.3"; exit 0; fi
scene=$1; out=$2; frame=$3
echo "Frame $frame start"
echo "50%"
if [ "\${FAKE_MODE:-ok}" = "fatal" ]; then echo "FATAL: no GPU here"; sleep 30; exit 1; fi
if [ "\${FAKE_MODE:-ok}" = "quiet" ]; then printf 'png' > "$(printf '%s%04d.png' "$out" "$frame")"; exit 0; fi
printf 'png' > "$(printf '%s%04d.png' "$out" "$frame")"
echo "Saved $out"
`;

const FAKE_COMMANDLINE = `#!/bin/bash
start=1; out=""
while [ $# -gt 0 ]; do
  case "$1" in
    -frame) start=$2; shift 4 ;;
    -oimage) out=$2; shift 2 ;;
    *) shift ;;
  esac
done
echo "Rendering frame $start at <now>"
echo "Progress: 50%"
printf 'png' > "$(printf '%s%04d.png' "$out" $start)"
echo "Rendering successful: 0.5 sec."
`;

function recipeYaml(exe: string): string {
  return `id: fake-cmd
name: Fake renderer
version: 1
adapter: command
scene: [".usd"]
detect:
  executable:
    linux: ["/nope/fake", "${exe}"]
  version:
    command: ["{exe}", "--version"]
    match: '^fake (\\d+\\.\\d+\\.\\d+)'
render:
  command: ["{exe}", "{scene}", "{out_dir}/{out_base}", "{frame}"]
log:
  frame_started: '^Frame (\\d+) start'
  progress: '^(\\d+)%$'
  frame_done: '^Saved '
  error: ['FATAL:']
outputs: "{out_dir}/{out_base}*.png"
`;
}

describe('the pieces', () => {
  it('outputs patterns with * match one folder level', () => {
    expect(globToRegExp('/w/out/scene*.png').test('/w/out/scene0001.png')).toBe(true);
    expect(globToRegExp('/w/out/scene*.png').test('/w/out/AOV/scene0001.png')).toBe(false);
    expect(globToRegExp('C:\\w\\out\\scene*.png').test('C:/w/out/scene0001.png')).toBe(true);
  });

  it('log lines: the frame, the progress, the end, and the line that stops the program', () => {
    const matches = new LogMatches(REDSHIFT_RECIPE, rulesFor(REDSHIFT_RECIPE));
    expect(matches.see('Rendering frame 12 at <Mon>')).toBeNull();
    expect(matches.see('Progress: 40%')).toBeNull();
    expect(matches.see('Rendering successful: 3.1 sec.')).toBeNull();
    expect(matches.see('Error: Invalid License')).toBe('Error: Invalid License');
    expect(matches.toJson()).toMatchObject({ frameStarted: ['Rendering frame 12 at <Mon>'], progress: { count: 1, last: 'Progress: 40%' }, frameDone: ['Rendering successful: 3.1 sec.'], noLicense: ['Error: Invalid License'] });
  });
});

describe.skipIf(process.platform === 'win32')('a recipe test on this machine', () => {
  let root: string;
  let install: C4dInstall;
  let fake: string;
  let scene: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'rende-recipe-test-'));
    const c4d = join(root, 'c4d');
    await mkdir(c4d);
    await writeFile(join(c4d, 'setup_c4d_env'), '# o ambiente do C4D (de mentira)\n');
    await writeFile(join(c4d, 'Commandline'), FAKE_COMMANDLINE);
    await chmod(join(c4d, 'Commandline'), 0o755);
    install = { platform: 'linux', dir: c4d, binDir: c4d, commandline: join(c4d, 'Commandline'), c4dpy: join(c4d, 'c4dpy'), version: '2026.4' };
    fake = join(root, 'bin', 'fake-render');
    await mkdir(join(root, 'bin'));
    await writeFile(fake, FAKE_RENDERER);
    await chmod(fake, 0o755);
    scene = join(root, 'artist', 'scene.c4d');
    await mkdir(join(root, 'artist'));
    await writeFile(scene, 'scene');
  });

  afterEach(async () => {
    delete process.env['FAKE_MODE'];
    await rm(root, { recursive: true, force: true });
  });

  function context(api: Partial<AgentApi> = {}): TaskContext {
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
    return {
      api: api as AgentApi,
      config,
      install,
      arch: 'x64',
      logger: createLogger({ out: () => undefined, err: () => undefined }),
      probeScript: join(root, 'probe.py'),
      heartbeatSeconds: 1,
      shutdown: new AbortController().signal,
      gpus: [0, 1],
    };
  }

  function claimed(yaml: string, withScene = true): ClaimedTest {
    return {
      id: 'cmtest00001',
      yaml,
      scene: withScene ? { jobNumber: 7, file: 'scene.c4d', key: `file:${scene}`, bytes: 5, hash: null, url: null } : null,
      frame: withScene ? 3 : null,
      take: null,
      timeoutMinutes: 5,
    };
  }

  const run = (test: ClaimedTest, ctx = context()) => testRecipe(test, ctx, new AbortController().signal, () => false);

  it('finds the program by the list of paths and asks its version', async () => {
    const recipe = validateRecipe(recipeYaml(fake)).recipe;
    if (recipe === null) throw new Error('the test recipe is not valid');
    const found = await findProgram(recipe, { platform: 'linux', env: {}, c4d: null, redshiftVersion: null });
    expect(found).toEqual({ found: true, exe: fake, version: '1.2.3', looked: ['/nope/fake', fake], note: null });
    const inPath = await findProgram(validateRecipe(recipeYaml('fake-render')).recipe ?? recipe, { platform: 'linux', env: { PATH: join(root, 'bin') }, c4d: null, redshiftVersion: null });
    expect(inPath).toMatchObject({ found: true, exe: fake, looked: ['/nope/fake', 'fake-render (in PATH)'] });
    const missing = await findProgram(validateRecipe(recipeYaml('/nope/also')).recipe ?? recipe, { platform: 'linux', env: {}, c4d: null, redshiftVersion: null });
    expect(missing).toMatchObject({ found: false, exe: null, looked: ['/nope/fake', '/nope/also'] });
  });

  it('without a job, only looks for the program', async () => {
    const { result, preview } = await run(claimed(recipeYaml(fake), false));
    expect(result).toMatchObject({ passed: true, detect: { found: true, exe: fake, version: '1.2.3' } });
    expect(result.reason).toContain('No job was given');
    expect(preview).toBeNull();
  });

  it('renders one frame with a command recipe: the command, the matches, the files and the picture', async () => {
    const { result, preview } = await run(claimed(recipeYaml(fake)));
    const out = join(root, 'work', 'tests', 'cmtest00001', 'out');
    expect(result.passed).toBe(true);
    expect(result.render?.command?.[0]).toBe(fake);
    expect(result.render?.command?.slice(2)).toEqual([`${out}/scene`, '3']);
    expect(result.render).toMatchObject({ exitCode: 0, stoppedBecause: null });
    expect(result.matches).toMatchObject({ frameStarted: ['Frame 3 start'], progress: { count: 1, last: '50%' }, frameDone: [`Saved ${out}/scene`], error: [] });
    expect(result.outputs).toEqual({ files: [{ name: 'scene0003.png', bytes: 3 }], expected: `${out}/scene*.png`, matched: 1 });
    expect(preview).toBe(join(out, 'scene0003.png'));
  });

  it('a line the recipe calls an error stops the program and fails the test with it', async () => {
    process.env['FAKE_MODE'] = 'fatal';
    const { result } = await run(claimed(recipeYaml(fake)));
    expect(result.passed).toBe(false);
    expect(result.reason).toContain('FATAL: no GPU here');
    expect(result.matches?.error).toEqual(['FATAL: no GPU here']);
    expect(result.render?.stoppedBecause).toBe('fatal');
  });

  it('a frame with no frame_done line fails and says which pattern did not match', async () => {
    process.env['FAKE_MODE'] = 'quiet';
    const { result } = await run(claimed(recipeYaml(fake)));
    expect(result.passed).toBe(false);
    expect(result.reason).toContain('log.frame_done');
    expect(result.outputs?.matched).toBe(1);
  });

  it('renders with the c4d adapter through the Commandline (the Redshift recipe)', async () => {
    const yaml = await readFile(join(process.cwd(), 'recipes', 'c4d-redshift.yaml'), 'utf8');
    const { result } = await run(claimed(yaml));
    expect(result).toMatchObject({ passed: true, detect: { found: true, exe: install.commandline } });
    expect(result.render?.command).toContain('-redshift-gpu');
    expect(result.outputs?.matched).toBe(1);
  });

  it('an invalid recipe never runs', async () => {
    const { result } = await run(claimed('id: x\nname: X\n'));
    expect(result.passed).toBe(false);
    expect(result.recipeErrors?.length).toBeGreaterThan(0);
  });

  it('runRecipeTest sends the result and cleans the test folder', async () => {
    const sent: unknown[] = [];
    const ctx = context({ testComplete: async (_id, body) => (sent.push(body), { ok: true as const }) });
    expect(await runRecipeTest(claimed(recipeYaml(fake)), ctx)).toBe('reported');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ result: { passed: true } });
    await expect(stat(join(root, 'work', 'tests', 'cmtest00001'))).rejects.toThrow();
  });
});
