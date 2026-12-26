/**
 * A TELA SETTINGS › RENDERERS (22/12/2026, etapa 7 de notas internas, `npm run test:db`): só o admin abre;
 * a lista; uma receita com as versões, as máquinas e os testes; e a conferência do editor, que diz por que o "Save"
 * ainda não pode — com as mesmas regras do `saveRecipe`.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { syncRecipes } from '@/lib/agent/api';
import { ForbiddenError } from '@/lib/errors';
import { readRecipeFiles } from '@/lib/recipes/files';
import { accessChange } from '@/lib/recipes/labels';
import { saveRecipe } from '@/lib/recipes/manage';
import { checkRecipe, recipeFile, rendererRows, rendererScreen, testMachines } from '@/lib/recipes/settings';
import { syncBuiltInRecipes } from '@/lib/recipes/store';
import { yamlHash } from '@/lib/recipes/tests';

import { machineCtx, makeJob, makeMachine, makeUser, openDb, resetDb, T0, userCtx, type UserActor } from './support';

const db = openDb();
let admin: UserActor;
let ana: UserActor;
let blender: string;

beforeEach(async () => {
  await resetDb(db);
  admin = await makeUser(db, 'leo@example.com', 'ADMIN');
  ana = await makeUser(db, 'ana@example.com', 'ARTIST');
  const files = await readRecipeFiles('recipes');
  await syncBuiltInRecipes(db, files);
  blender = files.find((file) => file.file === 'blender-cycles.yaml')?.text ?? '';
});

afterAll(async () => {
  await db.$disconnect();
});

const next = (yaml: string, version: number): string => yaml.replace(/^version: \d+/mu, `version: ${version}`);

describe('the renderers screen', () => {
  it('is only for admins', async () => {
    const artist = userCtx(db, ana);
    expect([await rendererRows(artist), await rendererScreen(artist, { id: 'blender-cycles' })]).toEqual([null, null]);
    await expect(checkRecipe(artist, { yaml: blender })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(recipeFile(artist, { id: 'c4d-redshift', version: null })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(testMachines(artist)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('lists each renderer with the machines that render with it and its jobs', async () => {
    await db.recipe.update({ where: { id: 'blender-cycles' }, data: { access: 'EVERYONE' } });
    const vm = await makeMachine(db, 'BLENDER-VM');
    await syncRecipes(machineCtx(db, vm), { found: [{ id: 'blender-cycles', version: '5.3.1' }] });
    await makeJob(userCtx(db, ana), { sceneFile: 'shot.blend', frames: '1-2', submit: true });
    expect((await rendererRows(userCtx(db, admin)))?.find((row) => row.id === 'blender-cycles')).toEqual({ id: 'blender-cycles', name: 'Blender + Cycles', access: 'EVERYONE', version: 3, machines: 'BLENDER-VM', jobs: 1 });
    expect(await rendererScreen(userCtx(db, admin), { id: 'blender-cycles', version: '99' })).toMatchObject({ version: 3, latest: 3, jobs: 1, machines: [{ name: 'BLENDER-VM', enabled: true, seen: true }], tests: [] });
    expect(await rendererScreen(userCtx(db, admin), { id: 'nope' })).toBeNull();
    expect(await recipeFile(userCtx(db, admin), { id: 'blender-cycles', version: '3' })).toEqual({ name: 'blender-cycles-v3.yaml', yaml: blender });
  });

  it('says why the text cannot be saved yet, and agrees with the save', async () => {
    const ctx = userCtx(db, admin);
    expect(await checkRecipe(ctx, { yaml: '' })).toMatchObject({ saveBlock: 'Choose a recipe file, or paste one.', errors: [] });
    const broken = await checkRecipe(ctx, { yaml: blender.replace("frame_done: '", "frame_done: '(") });
    expect([broken.saveBlock, broken.errors[0]?.path]).toEqual(['Fix the error first.', 'log.frame_done']);
    expect(broken.errors[0]?.line).toBeGreaterThan(1);

    const same = await checkRecipe(ctx, { yaml: blender });
    expect([same.saveBlock, same.nextVersion]).toEqual(['Nothing to save: this is version 3, as it was saved.', 4]);
    expect((await checkRecipe(ctx, { yaml: blender.replace('Blender 5.3 scenes', 'Scenes') })).saveBlock).toContain('a saved version never changes');
    // O que ela roda: o comando do frame e o que instala como root.
    expect(same.runs.map((run) => run.when)).toEqual(['To find the version', 'For each frame', 'As root, on a new cloud machine']);
    expect(same.runs[1]?.command).toContain('[--scene {take}]');

    await db.recipe.update({ where: { id: 'blender-cycles' }, data: { access: 'OFF' } });
    // Desligada: salva sem teste. Ligada: só com um teste que passou com este texto.
    expect((await checkRecipe(ctx, { yaml: next(blender, 4) })).saveBlock).toBeNull();
    expect((await saveRecipe(ctx, { yaml: next(blender, 4) })).version).toBe(4);
    await db.recipe.update({ where: { id: 'blender-cycles' }, data: { access: 'ADMINS' } });
    const job = await makeJob(ctx, { sceneFile: 'shot.blend', sceneKey: 'cenas/x/shot.blend', frames: '1' });
    await db.job.update({ where: { id: job.id }, data: { createdAt: T0 } });
    const five = next(blender, 5);
    const waiting = await checkRecipe(ctx, { yaml: five });
    expect([waiting.tested, waiting.jobs]).toEqual([false, [{ number: job.number, name: 'Test' }]]);
    expect(waiting.saveBlock).toContain('Test it first');
    const vm = await makeMachine(db, 'BLENDER-VM');
    await db.recipeTest.create({ data: { recipeId: 'blender-cycles', recipeVersion: 5, yaml: five, yamlHash: yamlHash(five), machineId: vm.id, jobId: job.id, frame: 1, status: 'PASSED', finishedAt: T0, createdAt: T0 } });
    expect(await checkRecipe(ctx, { yaml: five })).toMatchObject({ tested: true, saveBlock: null });
    expect((await saveRecipe(ctx, { yaml: five })).version).toBe(5);
    expect((await rendererScreen(ctx, { id: 'blender-cycles' }))?.tests).toEqual([expect.objectContaining({ status: 'PASSED', note: `v5 · BLENDER-VM · #${job.number}, frame 1 · just now` })]);
  });

  it('warns before turning off a renderer with jobs, or touching the one of every job', () => {
    expect(accessChange({ id: 'blender-cycles', name: 'Blender', jobs: 2, to: 'OFF' })).toMatchObject({ danger: true, body: expect.stringContaining('The 2 jobs already sent will wait') as string });
    expect(accessChange({ id: 'c4d-redshift', name: 'Redshift', jobs: 0, to: 'ADMINS' })).toMatchObject({ danger: true, body: expect.stringContaining('almost every job') as string });
    expect(accessChange({ id: 'blender-cycles', name: 'Blender', jobs: 0, to: 'EVERYONE' }).danger).toBe(false);
  });
});
