/**
 * OS TESTES DE RECEITA E O SALVAR (21/12/2026, etapa 4 de notas internas, `npm run test:db`): o
 * admin manda um teste para uma máquina, a pista 0 pega, o resultado volta; o teste parado vence; salvar uma
 * versão nova de uma receita ligada pede um teste que passou com o mesmo texto.
 */
import { join } from 'node:path';

import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { hello, testClaim, testComplete } from '@/lib/agent/api';
import { ConflictError, ForbiddenError, NotFoundError } from '@/lib/errors';
import { readRecipeFiles } from '@/lib/recipes/files';
import { getRecipe, listRecipes, saveRecipe, setRecipeAccess } from '@/lib/recipes/manage';
import { syncBuiltInRecipes } from '@/lib/recipes/store';
import { getRecipeTest, GRACE_MINUTES, QUEUE_MINUTES, startRecipeTest } from '@/lib/recipes/tests';

import { at, machineCtx, makeJob, makeMachine, makeUser, openDb, resetDb, T0, userCtx, type TestMachine, type UserActor } from './support';

const db = openDb();
let admin: UserActor;
let ana: UserActor;
let tower: TestMachine;

const FAKE = `id: fake-cmd
name: Fake renderer
version: 1
adapter: command
scene: [".c4d"]
detect:
  executable:
    linux: ["/opt/fake/fake"]
render:
  command: ["{exe}", "{scene}", "{out_dir}/{out_base}", "{frame}"]
log:
  frame_done: '^Saved '
outputs: "{out_dir}/{out_base}*.png"
`;

const passed = { passed: true, reason: 'Frame 3 rendered.', detect: { found: true, exe: '/opt/fake/fake', version: null } };

beforeEach(async () => {
  await resetDb(db);
  admin = await makeUser(db, 'leo@example.com', 'ADMIN');
  ana = await makeUser(db, 'ana@example.com', 'ARTIST');
  tower = await makeMachine(db, 'TOWER-TESTE');
  await db.machine.update({ where: { id: tower.id }, data: { agentVersion: '0.22.0', lastSeenAt: T0 } });
  await syncBuiltInRecipes(db, await readRecipeFiles(join(process.cwd(), 'recipes')));
});

afterAll(async () => {
  await db.$disconnect();
});

async function jobWithScene(): Promise<number> {
  const job = await makeJob(userCtx(db, admin), { frames: '3-8', sceneKey: 'file:/x/scene.c4d', submit: true });
  return job.number;
}

describe('test_recipe', () => {
  it('only an admin sends a test, and only a recipe that passes the check', async () => {
    await expect(startRecipeTest(userCtx(db, ana), { yaml: FAKE, machine: 'TOWER-TESTE' })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(startRecipeTest(userCtx(db, admin), { yaml: 'id: x\n', machine: 'TOWER-TESTE' })).rejects.toBeInstanceOf(ConflictError);
    await expect(startRecipeTest(userCtx(db, admin), { yaml: FAKE, machine: 'NOPE' })).rejects.toBeInstanceOf(NotFoundError);
    await expect(startRecipeTest(userCtx(db, admin), { yaml: FAKE, machine: 'TOWER-TESTE', frame: 3 })).rejects.toMatchObject({ reason: 'TEST_FRAME_WITHOUT_JOB' });
  });

  it('the machine takes it between tasks, with the scene of the job, and sends the result back', async () => {
    const number = await jobWithScene();
    const started = await startRecipeTest(userCtx(db, admin), { yaml: FAKE, machine: 'tower-teste', job: number });
    expect(started).toMatchObject({ status: 'QUEUED', machine: 'TOWER-TESTE', recipe: { id: 'fake-cmd', version: 1 }, job: number, frame: 3, notes: [] });
    // Um por máquina de cada vez.
    await expect(startRecipeTest(userCtx(db, admin), { yaml: FAKE, machine: 'TOWER-TESTE' })).rejects.toMatchObject({ reason: 'TEST_BUSY' });

    const agent = machineCtx(db, tower, at(5));
    expect((await hello(agent, { os: 'linux', hostname: 'h', agentVersion: '0.22.0', gpuCount: 1 })).recipeTests).toBe(true);
    const { test } = await testClaim(agent);
    expect(test).toMatchObject({ id: started.id, yaml: FAKE, scene: { jobNumber: number, file: 'scene.c4d', key: 'file:/x/scene.c4d', url: null }, frame: 3, timeoutMinutes: 30 });
    expect((await testClaim(agent)).test).toBeNull();
    expect((await getRecipeTest(userCtx(db, admin, at(6)), started.id)).status).toBe('RUNNING');

    // Outra máquina não manda o resultado de um teste que não é dela.
    const other = await makeMachine(db, 'OUTRA');
    await expect(testComplete(machineCtx(db, other, at(9)), started.id, { result: passed })).rejects.toMatchObject({ reason: 'TEST_NOT_HELD' });
    await testComplete(machineCtx(db, tower, at(10)), started.id, { result: passed });
    const view = await getRecipeTest(userCtx(db, admin, at(11)), started.id);
    expect(view).toMatchObject({ status: 'PASSED', summary: 'Frame 3 rendered.', result: { passed: true }, hasPreview: false });
    await expect(getRecipeTest(userCtx(db, ana, at(11)), started.id)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('says why it may wait: an old agent, a machine not heard from', async () => {
    await db.machine.update({ where: { id: tower.id }, data: { agentVersion: '0.21.0', lastSeenAt: at(-3600) } });
    const started = await startRecipeTest(userCtx(db, admin), { yaml: FAKE, machine: 'TOWER-TESTE' });
    expect(started.notes).toHaveLength(2);
    expect(started.notes[0]).toContain('0.22.0');
  });

  it('expires when nobody takes it, and when the machine stops answering', async () => {
    const waiting = await startRecipeTest(userCtx(db, admin), { yaml: FAKE, machine: 'TOWER-TESTE' });
    const late = await getRecipeTest(userCtx(db, admin, at(QUEUE_MINUTES * 60 + 1)), waiting.id);
    expect(late.status).toBe('EXPIRED');
    expect(late.summary).toContain('did not pick it up');

    const running = await startRecipeTest(userCtx(db, admin, at(QUEUE_MINUTES * 60 + 2)), { yaml: FAKE, machine: 'TOWER-TESTE' });
    const claimedAt = at(QUEUE_MINUTES * 60 + 3);
    await testClaim(machineCtx(db, tower, claimedAt));
    const gone = await getRecipeTest(userCtx(db, admin, new Date(claimedAt.getTime() + (30 + GRACE_MINUTES) * 60_000 + 1000)), running.id);
    expect(gone.status).toBe('EXPIRED');
    expect(gone.summary).toContain('stopped answering');
  });
});

describe('save_recipe and set_recipe_access', () => {
  it('a new recipe is saved OFF; the same version again is refused', async () => {
    await expect(saveRecipe(userCtx(db, ana), { yaml: FAKE })).rejects.toBeInstanceOf(ForbiddenError);
    expect(await saveRecipe(userCtx(db, admin), { yaml: FAKE })).toEqual({ id: 'fake-cmd', version: 1, access: 'OFF', created: true, testedBy: null });
    await expect(saveRecipe(userCtx(db, admin), { yaml: FAKE })).rejects.toMatchObject({ reason: 'RECIPE_VERSION_TAKEN' });
    // OFF: sem teste, a versão 2 entra.
    expect(await saveRecipe(userCtx(db, admin), { yaml: FAKE.replace('version: 1', 'version: 2') })).toMatchObject({ version: 2, created: false, testedBy: null });
    expect((await getRecipe(userCtx(db, admin), { recipe: 'fake-cmd' })).versions.map((row) => row.version)).toEqual([2, 1]);
  });

  it('a new version of a recipe that is on needs a passed test of that exact text, with a frame', async () => {
    await saveRecipe(userCtx(db, admin), { yaml: FAKE });
    expect(await setRecipeAccess(userCtx(db, admin), { recipe: 'fake-cmd', access: 'ADMINS' })).toEqual({ id: 'fake-cmd', access: 'ADMINS', was: 'OFF' });
    const v2 = FAKE.replace('version: 1', 'version: 2');
    await expect(saveRecipe(userCtx(db, admin), { yaml: v2 })).rejects.toMatchObject({ reason: 'RECIPE_NOT_TESTED' });

    // Um teste sem job (só achou o programa) não vale.
    const detectOnly = await startRecipeTest(userCtx(db, admin), { yaml: v2, machine: 'TOWER-TESTE' });
    await testClaim(machineCtx(db, tower, at(1)));
    await testComplete(machineCtx(db, tower, at(2)), detectOnly.id, { result: passed });
    await expect(saveRecipe(userCtx(db, admin, at(3)), { yaml: v2 })).rejects.toMatchObject({ reason: 'RECIPE_NOT_TESTED' });

    const number = await jobWithScene();
    const rendered = await startRecipeTest(userCtx(db, admin, at(4)), { yaml: `${v2}\n`, machine: 'TOWER-TESTE', job: number });
    await testClaim(machineCtx(db, tower, at(5)));
    await testComplete(machineCtx(db, tower, at(6)), rendered.id, { result: passed });
    expect(await saveRecipe(userCtx(db, admin, at(7)), { yaml: v2 })).toMatchObject({ version: 2, access: 'ADMINS', testedBy: `${rendered.id} on TOWER-TESTE` });
    // O job novo usa a versão nova.
    const job = await makeJob(userCtx(db, admin, at(8)), { frames: '1-2', recipe: 'fake-cmd' });
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id }, select: { recipeVersion: true } })).toEqual({ recipeVersion: 2 });
  });

  it('list_recipes: an artist sees only what she can use; an admin sees all, with the machines', async () => {
    await saveRecipe(userCtx(db, admin), { yaml: FAKE });
    await hello(machineCtx(db, tower), { os: 'linux', hostname: 'h', agentVersion: '0.22.0', c4dVersion: '2026.4', gpuCount: 1, recipes: [{ id: 'c4d-redshift', version: '2026.9.0' }] });
    await db.recipe.update({ where: { id: 'blender-cycles' }, data: { access: 'OFF' } });
    expect((await listRecipes(userCtx(db, ana))).map((row) => row.id)).toEqual(['c4d-redshift']);
    const all = await listRecipes(userCtx(db, admin));
    expect(all.map((row) => row.id)).toEqual(expect.arrayContaining(['blender-cycles', 'c4d-redshift', 'fake-cmd']));
    expect(all.find((row) => row.id === 'c4d-redshift')).toMatchObject({ access: 'EVERYONE', off: false, latestVersion: 1, machines: [{ name: 'TOWER-TESTE', on: true, agentHasIt: true }] });
    await expect(getRecipe(userCtx(db, ana), { recipe: 'fake-cmd' })).rejects.toBeInstanceOf(NotFoundError);
  });
});
