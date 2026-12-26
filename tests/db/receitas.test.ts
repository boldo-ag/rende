/**
 * AS RECEITAS NO SERVIDOR (21/12/2026, etapa 3b de notas internas, `npm run test:db`): as de
 * `recipes/` entram no banco, o job guarda a receita e a versão, o `hello` grava o que a máquina roda, o
 * switch de cada receita e o `OFF` decidem o `claim`, e a tarefa leva o YAML da receita.
 */
import { join } from 'node:path';

import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { claim, hello } from '@/lib/agent/api';
import { ForbiddenError } from '@/lib/errors';
import { renderAgain } from '@/lib/jobs/commands';
import { setMachineRecipe } from '@/lib/machines/commands';
import { readRecipeFiles } from '@/lib/recipes/files';
import { syncBuiltInRecipes } from '@/lib/recipes/store';

import { machineCtx, makeJob, makeMachine, makeUser, openDb, resetDb, skipProbes, T0, userCtx, type UserActor } from './support';

const db = openDb();
let admin: UserActor;
let ana: UserActor;

beforeEach(async () => {
  await resetDb(db);
  admin = await makeUser(db, 'leo@example.com', 'ADMIN');
  ana = await makeUser(db, 'ana@example.com', 'ARTIST');
});

afterAll(async () => {
  await db.$disconnect();
});

const builtIn = () => readRecipeFiles(join(process.cwd(), 'recipes'));

describe('the recipes that come with the Rende', () => {
  it('go into the database once, and an artist sends a job only with one that is on', async () => {
    expect((await syncBuiltInRecipes(db, await builtIn())).added).toEqual(expect.arrayContaining(['blender-cycles@3', 'c4d-redshift@1']));
    expect(await syncBuiltInRecipes(db, await builtIn())).toEqual({ added: [], rejected: [] });
    await db.recipe.update({ where: { id: 'blender-cycles' }, data: { access: 'ADMINS' } });
    await expect(makeJob(userCtx(db, ana), { sceneFile: 'shot.blend', frames: '1-2', recipe: 'blender-cycles' })).rejects.toBeInstanceOf(ForbiddenError);
    expect((await makeJob(userCtx(db, admin), { sceneFile: 'shot.blend', frames: '1-2', recipe: 'blender-cycles' })).number).toBeGreaterThan(0);
  });

  it('a new version of a file becomes a new version; a broken file is refused with the reason', async () => {
    await syncBuiltInRecipes(db, await builtIn());
    const files = await builtIn();
    const redshift = files.find((file) => file.file === 'c4d-redshift.yaml')!;
    const out = await syncBuiltInRecipes(db, [{ file: 'c4d-redshift.yaml', text: redshift.text.replace(/^version: 1$/mu, 'version: 2') }, { file: 'broken.yaml', text: 'id: broken\n' }]);
    expect(out.added).toEqual(['c4d-redshift@2']);
    expect(out.rejected).toHaveLength(1);
    expect(out.rejected[0]).toMatch(/^broken\.yaml: /u);
    const job = await makeJob(userCtx(db, ana), { frames: '1-2' });
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id }, select: { recipeId: true, recipeVersion: true } })).toEqual({ recipeId: 'c4d-redshift', recipeVersion: 2 });
  });
});

describe('the claim', () => {
  async function sentJob() {
    const job = await makeJob(userCtx(db, ana), { frames: '1-2', chunkSize: 1, submit: true });
    await skipProbes(db);
    return job;
  }

  it('the task carries the recipe of the job, with its YAML', async () => {
    await syncBuiltInRecipes(db, await builtIn());
    const job = await sentJob();
    const machine = await makeMachine(db, 'TORRE');
    const task = (await claim(machineCtx(db, machine, T0), { recipes: ['c4d-redshift'] })).task;
    expect(task?.job.number).toBe(job.number);
    expect(task?.recipe?.id).toBe('c4d-redshift');
    expect(task?.recipe?.version).toBe(1);
    expect(task?.recipe?.yaml).toMatch(/^id: c4d-redshift$/mu);
  });

  it('without the text in the database, the task says the recipe with no YAML (the agent uses its own)', async () => {
    await sentJob();
    const machine = await makeMachine(db, 'TORRE');
    const task = (await claim(machineCtx(db, machine, T0), {})).task;
    expect(task?.recipe).toEqual({ id: 'c4d-redshift', version: 1, yaml: null });
  });

  it('the machine switch and the OFF stop the frames of a recipe', async () => {
    await sentJob();
    const machine = await makeMachine(db, 'TORRE');
    await setMachineRecipe(userCtx(db, admin), { machineId: machine.id, recipeId: 'c4d-redshift', value: false });
    expect((await claim(machineCtx(db, machine, T0), { recipes: ['c4d-redshift'] })).task).toBeNull();
    await setMachineRecipe(userCtx(db, admin), { machineId: machine.id, recipeId: 'c4d-redshift', value: true });
    await db.recipe.update({ where: { id: 'c4d-redshift' }, data: { access: 'OFF' } });
    expect((await claim(machineCtx(db, machine, T0), { recipes: ['c4d-redshift'] })).task).toBeNull();
    await db.recipe.update({ where: { id: 'c4d-redshift' }, data: { access: 'EVERYONE' } });
    expect((await claim(machineCtx(db, machine, T0), { recipes: ['c4d-redshift'] })).task).not.toBeNull();
  });

  it('an agent that does not ask for a recipe gets nothing of it', async () => {
    await sentJob();
    const machine = await makeMachine(db, 'TORRE');
    expect((await claim(machineCtx(db, machine, T0), { recipes: [] })).task?.kind).toBe(undefined);
  });
});

const OTHER_ENGINE = `id: other-engine
name: Other engine
version: 1
adapter: command
scene: [.c4d]
detect:
  executable:
    linux: ["other"]
render:
  command: ["{exe}", "{scene}", "{frame}", "{out_dir}/{out_base}"]
log:
  frame_started: '^Frame (\\d+)'
  frame_done: '^Saved '
outputs: "{out_dir}/{out_base}*.png"
`;

describe('who decides', () => {
  /** Uma receita de comando que lê o `.c4d`, só para os admins. */
  const adminsOnly = () => db.recipe.create({ data: { id: 'other-engine', name: 'Other engine', adapter: 'command', access: 'ADMINS', versions: { create: { version: 1, yaml: OTHER_ENGINE } } } });

  it('Render again keeps the recipe for an admin, and gives the default one to an artist who cannot use it', async () => {
    await adminsOnly();
    const job = await makeJob(userCtx(db, ana), { frames: '1-2', submit: true });
    await db.job.update({ where: { id: job.id }, data: { recipeId: 'other-engine', recipeVersion: 1, sceneKey: 'file:/tmp/scene.c4d' } });
    const recipeOf = async (id: string) => (await db.job.findUniqueOrThrow({ where: { id }, select: { recipeId: true } })).recipeId;
    expect(await recipeOf((await renderAgain(userCtx(db, admin), { number: job.number })).id)).toBe('other-engine');
    expect(await recipeOf((await renderAgain(userCtx(db, ana), { number: job.number })).id)).toBe('c4d-redshift');
  });

  it('the hello writes only the known recipes, and keeps the switch the admin chose; an artist cannot change it', async () => {
    await adminsOnly();
    const machine = await makeMachine(db, 'TORRE');
    const recipes = [{ id: 'c4d-redshift', version: '2026.9.0' }, { id: 'other-engine', version: '1.0' }, { id: 'nobody-knows', version: null }];
    const say = () => hello(machineCtx(db, machine), { os: 'linux', hostname: 'torre', agentVersion: '0.30.1', c4dVersion: '2026.4', gpuCount: 2, recipes });
    const rows = () => db.machineRecipe.findMany({ where: { machineId: machine.id }, select: { recipeId: true, enabled: true }, orderBy: { recipeId: 'asc' } });
    await say();
    expect(await rows()).toEqual([{ recipeId: 'c4d-redshift', enabled: true }, { recipeId: 'other-engine', enabled: false }]);
    await expect(setMachineRecipe(userCtx(db, ana), { machineId: machine.id, recipeId: 'other-engine', value: true })).rejects.toBeInstanceOf(ForbiddenError);
    await setMachineRecipe(userCtx(db, admin), { machineId: machine.id, recipeId: 'other-engine', value: true });
    await setMachineRecipe(userCtx(db, admin), { machineId: machine.id, recipeId: 'c4d-redshift', value: false });
    await say();
    expect(await rows()).toEqual([{ recipeId: 'c4d-redshift', enabled: false }, { recipeId: 'other-engine', enabled: true }]);
    expect(await db.machineSwitch.findFirst({ where: { machineId: machine.id, switch: 'recipe:other-engine' }, select: { value: true } })).toEqual({ value: true });
  });
});
