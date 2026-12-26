/**
 * O BLENDER NO SERVIDOR (21/12/2026, etapa 5 de notas internas, `npm run test:db`): a receita diz as
 * cenas dela (`scene`), o job nasce com a receita da cena, o probe do `.blend` só vai para quem lê `.blend`, a
 * cena que o Rende não lê nasce com a análise feita, e o agente acha as receitas do banco pela rota `recipes`.
 */
import { join } from 'node:path';

import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { claim, hello, syncRecipes } from '@/lib/agent/api';
import { ConflictError } from '@/lib/errors';
import { setMachineRecipe } from '@/lib/machines/commands';
import { readRecipeFiles } from '@/lib/recipes/files';
import { recipeForScene, sceneExtensionsFor, syncBuiltInRecipes, usableRecipes } from '@/lib/recipes/store';

import { machineCtx, makeJob, makeMachine, makeUser, openDb, resetDb, userCtx, type UserActor } from './support';

const db = openDb();
let admin: UserActor;
let ana: UserActor;

beforeEach(async () => {
  await resetDb(db);
  admin = await makeUser(db, 'leo@example.com', 'ADMIN');
  ana = await makeUser(db, 'ana@example.com', 'ARTIST');
  await syncBuiltInRecipes(db, await readRecipeFiles(join(process.cwd(), 'recipes')));
  // Os testes ligam o Blender quando precisam (num banco novo ele já nasce ligado, etapa 8c).
  await db.recipe.update({ where: { id: 'blender-cycles' }, data: { access: 'OFF' } });
});

afterAll(async () => {
  await db.$disconnect();
});

/** O Blender ligado para todos (o `beforeEach` o desliga). */
async function blenderOn(): Promise<void> {
  await db.recipe.update({ where: { id: 'blender-cycles' }, data: { access: 'EVERYONE' } });
}

describe('the scenes of each recipe', () => {
  it('a .blend goes to Blender only when someone can use it, and a .c4d stays on Redshift', async () => {
    let choices = await usableRecipes(userCtx(db, ana));
    expect(sceneExtensionsFor(choices)).toEqual(['.c4d']);
    expect(recipeForScene(choices, 'shot.blend')).toBeNull();
    await blenderOn();
    choices = await usableRecipes(userCtx(db, ana));
    expect(sceneExtensionsFor(choices).sort()).toEqual(['.blend', '.c4d']);
    expect(recipeForScene(choices, 'shots/Shot_010.BLEND')?.id).toBe('blender-cycles');
    expect(recipeForScene(choices, 'CENA04.c4d')?.id).toBe('c4d-redshift');
  });

  it('a job is born with the recipe of its scene, and a recipe never gets a scene it does not render', async () => {
    await blenderOn();
    const shot = await makeJob(userCtx(db, ana), { sceneFile: 'shot.blend', frames: '1-3' });
    expect(await db.job.findUniqueOrThrow({ where: { id: shot.id }, select: { recipeId: true } })).toEqual({ recipeId: 'blender-cycles' });
    await expect(makeJob(userCtx(db, ana), { sceneFile: 'shot.blend', frames: '1-3', recipe: 'c4d-redshift' })).rejects.toBeInstanceOf(ConflictError);
    await expect(makeJob(userCtx(db, ana), { sceneFile: 'CENA.c4d', frames: '1-3', recipe: 'blender-cycles' })).rejects.toThrow('Blender + Cycles does not render .c4d scenes.');
  });
});

describe('the probe of a .blend', () => {
  it('only reaches an agent that says it reads .blend', async () => {
    await blenderOn();
    await makeJob(userCtx(db, ana), { sceneFile: 'shot.blend' });
    const tower = await makeMachine(db, 'TORRE');
    const ctx = machineCtx(db, tower);
    // O agente de antes (sem `probeScenes`) e o de hoje sem o Blender: só o `.c4d`.
    expect((await claim(ctx, { slot: 'probe' })).task).toBeNull();
    expect((await claim(ctx, { slot: 'probe', recipes: ['c4d-redshift'], probeScenes: ['.c4d'] })).task).toBeNull();
    const got = await claim(ctx, { slot: 'probe', recipes: ['c4d-redshift', 'blender-cycles'], probeScenes: ['.c4d', '.blend'] });
    expect(got.task?.kind).toBe('PROBE');
    expect(got.task?.job.scene.file).toBe('shot.blend');
  });

  it('a .c4d still goes to the agent of before', async () => {
    await makeJob(userCtx(db, ana), { sceneFile: 'CENA04.c4d' });
    const tower = await makeMachine(db, 'TORRE');
    expect((await claim(machineCtx(db, tower), { slot: 'probe' })).task?.kind).toBe('PROBE');
  });
});

describe('the recipes of the farm on the agent', () => {
  it('the agent gets the recipes that are on (not the built-in ones) and records what it found, off until an admin turns it on', async () => {
    const tower = await makeMachine(db, 'TORRE');
    const ctx = machineCtx(db, tower);
    await hello(ctx, { os: 'linux', hostname: 'torre', agentVersion: '0.23.0', c4dVersion: '2026.4', gpuCount: 2, recipes: [{ id: 'c4d-redshift', version: '2026.9.0' }] });
    // O Blender está `OFF`: nada a procurar.
    expect((await syncRecipes(ctx, { found: [] })).recipes).toEqual([]);
    await blenderOn();
    const reply = await syncRecipes(ctx, { found: [] });
    expect(reply.recipes.map((recipe) => [recipe.id, recipe.version, recipe.adapter])).toEqual([['blender-cycles', 3, 'blender']]);
    expect(reply.recipes[0]?.yaml).toContain('id: blender-cycles');
    await syncRecipes(ctx, { found: [{ id: 'blender-cycles', version: '5.3.1' }] });
    const row = await db.machineRecipe.findUniqueOrThrow({ where: { machineId_recipeId: { machineId: tower.id, recipeId: 'blender-cycles' } } });
    // `EVERYONE` liga na hora, como o Redshift; as `ADMINS` esperam o admin.
    expect(row.enabled).toBe(true);
    expect(row.seenAt).not.toBeNull();
  });

  it('the frames of a Blender job go to the machine with Blender switched on', async () => {
    await blenderOn();
    await db.recipe.update({ where: { id: 'blender-cycles' }, data: { access: 'ADMINS' } });
    const shot = await makeJob(userCtx(db, admin), { sceneFile: 'shot.blend', frames: '1-2', submit: true });
    await db.task.updateMany({ where: { jobId: shot.id, kind: 'PROBE' }, data: { status: 'DONE' } });
    const tower = await makeMachine(db, 'TORRE');
    const ctx = machineCtx(db, tower);
    await syncRecipes(ctx, { found: [{ id: 'blender-cycles', version: '5.3.1' }] });
    const wants = { slot: 'render' as const, recipes: ['c4d-redshift', 'blender-cycles'], probeScenes: ['.c4d', '.blend'] };
    // `ADMINS`: a máquina nasce desligada para ele.
    expect((await claim(ctx, wants)).task).toBeNull();
    await setMachineRecipe(userCtx(db, admin), { machineId: tower.id, recipeId: 'blender-cycles', value: true });
    const got = await claim(ctx, wants);
    expect(got.task?.kind).toBe('RENDER');
    expect(got.task?.recipe?.id).toBe('blender-cycles');
    expect(got.task?.recipe?.yaml).toContain('adapter: blender');
  });
});
