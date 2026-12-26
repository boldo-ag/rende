/**
 * O BLENDER NO AGENTE (21/12/2026, etapa 5 de notas internas): as receitas do banco achadas na
 * máquina (`FarmRecipes`), o comando de render de uma receita de comando (`commandRenderLaunch`) e as linhas do
 * log do Blender (o `Fra:N` repetido com o `Sample x/y` na mesma linha).
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { hasC4d, noC4d } from '../agent/c4d';
import { FarmRecipes } from '../agent/farm-recipes';
import { classifyLine } from '../agent/log-lines';
import { describeTimings, FrameTimer, timingLines } from '../agent/timings';
import { loadRecipe, rulesFor } from '../agent/recipe';
import type { Found } from '../agent/recipe-test';
import { claimWants, commandRenderLaunch } from '../agent/task';
import type { RecipesRequest, RecipesResponse } from '../src/lib/agent/protocol';
import type { Recipe } from '../src/lib/recipes/schema';

const blenderYaml = () => readFile(join(process.cwd(), 'recipes', 'blender-cycles.yaml'), 'utf8');

function quietLogger() {
  const lines: string[] = [];
  return { lines, info: (line: string) => lines.push(line), warn: (line: string) => lines.push(`WARN ${line}`) };
}

describe('the recipes of the farm on this machine', () => {
  it('finds Blender, asks for its frames and its scenes, and tells the server once', async () => {
    const yaml = await blenderYaml();
    const calls: RecipesRequest[] = [];
    const api = {
      recipes: async (body: RecipesRequest): Promise<RecipesResponse> => {
        calls.push(body);
        return { recipes: [{ id: 'blender-cycles', version: 1, adapter: 'blender', yaml }, { id: 'future-thing', version: 1, adapter: 'houdini', yaml: 'id: x' }] };
      },
    };
    const logger = quietLogger();
    const find = async (recipe: Recipe): Promise<Found> => ({ found: true, exe: '/opt/blender/blender', version: '5.3.1', looked: ['/opt/blender/blender'], note: recipe.name });
    const farm = new FarmRecipes({ api, logger, find, hasC4d: true });
    expect(farm.probeScenes()).toEqual(['.c4d']);
    await farm.refresh();
    expect(farm.ids()).toEqual(['blender-cycles']);
    expect(farm.get('blender-cycles')?.exe).toBe('/opt/blender/blender');
    expect(farm.probeScenes()).toEqual(['.c4d', '.blend']);
    // A primeira pergunta vai vazia; a segunda conta o que achou. O adaptador que o agente não conhece fica de fora.
    expect(calls).toEqual([{ found: [] }, { found: [{ id: 'blender-cycles', version: '5.3.1' }] }]);
    expect(logger.lines).toContain('renderer Blender + Cycles 5.3.1 found at /opt/blender/blender');
    // De novo, sem mudança: uma pergunta só.
    await farm.refresh();
    expect(calls).toHaveLength(3);
  });

  it('a server that does not know the route, or that fails, changes nothing', async () => {
    const logger = quietLogger();
    const none = new FarmRecipes({ api: {}, logger, find: async () => ({ found: false, exe: null, version: null, looked: [], note: null }), hasC4d: false });
    await none.refresh();
    expect(none.ids()).toEqual([]);
    expect(none.probeScenes()).toEqual([]);
    const failing = new FarmRecipes({ api: { recipes: async () => Promise.reject(new Error('offline')) }, logger, find: async () => ({ found: false, exe: null, version: null, looked: [], note: null }), hasC4d: true });
    await failing.refresh();
    expect(logger.lines.some((line) => line.startsWith('WARN could not get the renderer recipes of the farm'))).toBe(true);
  });
});

describe('a machine without Cinema 4D', () => {
  it('asks only for the recipes it found, and reads only their scenes', async () => {
    const yaml = await blenderYaml();
    const farm = new FarmRecipes({
      api: { recipes: async () => ({ recipes: [{ id: 'blender-cycles', version: 2, adapter: 'blender', yaml }] }) },
      logger: quietLogger(),
      find: async () => ({ found: true, exe: '/opt/blender/blender', version: '5.3.1', looked: [], note: null }),
      hasC4d: false,
    });
    await farm.refresh();
    const install = noC4d('linux');
    expect(hasC4d(install)).toBe(false);
    expect(claimWants({ recipes: true, farm, install })).toEqual({ recipes: ['blender-cycles'], probeScenes: ['.blend'] });
    // Sem a rota das receitas (o servidor de antes): nada de probe do `.c4d`.
    expect(claimWants({ recipes: true, farm: null, install })).toEqual({ recipes: [], probeScenes: [] });
    // Com o C4D, como antes.
    expect(claimWants({ recipes: true, farm: null })).toEqual({ recipes: ['c4d-redshift'] });
  });
});

describe('the render command of a command recipe', () => {
  it('fills the frames of the task, the take group, the output and the GPUs of the lane', async () => {
    const recipe = loadRecipe(await blenderYaml(), 'test');
    const install = { dir: '/opt/maxon', c4dpy: '/opt/maxon/c4dpy' };
    const spec = commandRenderLaunch(recipe, '/opt/blender/blender', { scene: '/cache/shot.blend', frames: { start: 7, end: 7, step: 1, count: 1 }, take: null, outDir: '/out/job-9', base: 'shot_', workDir: '/work/t1', gpus: [0, 1], install });
    expect(spec.command).toBe('/opt/blender/blender');
    expect(spec.args).toContain('/cache/shot.blend');
    expect(spec.args).not.toContain('--scene');
    expect(spec.args).toContain('/out/job-9/shot_####');
    expect(spec.args).toContain('7');
    expect(spec.cwd).toBe('/out/job-9');
    expect(spec.env).toEqual({ CUDA_VISIBLE_DEVICES: '0,1' });
    const withTake = commandRenderLaunch(recipe, '/opt/blender/blender', { scene: '/cache/shot.blend', frames: { start: 7, end: 7, step: 1, count: 1 }, take: 'Scene.001', outDir: '/out', base: 'shot_Scene.001', workDir: '/w', gpus: [], install });
    expect(withTake.args.join(' ')).toContain('--scene Scene.001');
    // Sem placa na pista: nada de `CUDA_VISIBLE_DEVICES=""`.
    expect(withTake.env).toEqual({});
  });
});

describe('the frame times of a command recipe', () => {
  it('a frame goes from its first Fra line to the Saved line, and the summary does not talk about Redshift', async () => {
    const recipe = loadRecipe(await blenderYaml(), 'test');
    const rules = rulesFor(recipe);
    const timer = new FrameTimer(1000, 'Info', { frameStarted: rules.frameStarted, frameDone: rules.frameDone });
    timer.line('00:02.403  render           | Rendering frame 6', 2000);
    timer.line('00:03.060  render           | Fra: 6 | Mem: 1M | Synchronizing object | Cube', 3000);
    timer.line('00:04.832  render           | Fra: 6 | Mem: 724M | Sample 128/128', 4800);
    timer.line("00:05.283  render           | Saved: '/out/shot_0006.png'", 5300);
    timer.line('00:05.283  render           | Fra: 6 | Mem: 724M | Finished', 5310);
    timer.line('00:06.000  render           | Fra: 7 | Mem: 1M | Synchronizing object | Cube', 6000);
    timer.line("00:08.500  render           | Saved: '/out/shot_0007.png'", 8500);
    const timings = timer.timings();
    expect(timings.startupSeconds).toBe(2);
    expect(timings.frames.map((frame) => [frame.frame, frame.seconds, frame.redshiftSeconds])).toEqual([[6, 2.3, null], [7, 2.5, null]]);
    expect(describeTimings(timings)).toBe('timing: opening 2 s; 2 frames, 2.4 s per frame');
    expect(timingLines(timings)).toEqual(['frame 6: 2.3 s', 'frame 7: 2.5 s']);
  });
});

describe('the log of Blender', () => {
  it('a Fra line with the samples is progress, not a new frame', async () => {
    const rules = rulesFor(loadRecipe(await blenderYaml(), 'test'));
    expect(classifyLine('Fra:7 Mem:812.40M (Peak 1024.10M) | Time:00:03.21 | Remaining:00:20.10 | Mem:512.00M, Peak:600.00M | Scene, ViewLayer | Sample 32/128', rules)).toEqual({ kind: 'progress', percent: 25 });
    expect(classifyLine('Fra:7 Mem:812.40M (Peak 1024.10M) | Time:00:00.50 | Mem:0.00M, Peak:0.00M | Scene, ViewLayer | Synchronizing object | Cube', rules)).toEqual({ kind: 'frame', frame: 7 });
    expect(classifyLine("Saved: '/out/job-9/shot_0007.png'", rules).kind).toBe('success');
    // O formato do Blender 5.3 (a hora e o módulo antes): o que a versão 3 da receita lê.
    expect(classifyLine('00:04.832  render           | Fra: 6 | Mem: 724M | Sample 64/128', rules)).toEqual({ kind: 'progress', percent: 50 });
    expect(classifyLine("00:05.283  render           | Saved: '/out/shot_0006.png'", rules).kind).toBe('success');
  });
});
