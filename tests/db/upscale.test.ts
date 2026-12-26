/**
 * O UPSCALE no banco de verdade (marco 10, `npm run test:db`): o job de render com upscale (as tarefas
 * nascem quando o último bloco termina, o job só fica DONE depois delas, as saídas vão para
 * `upscaled/` e o original fica), o job sem imagem que dê para aumentar, o agente de antes (que não
 * recebe tarefa de upscale) e o job avulso (o zip de imagens, do upload ao fim).
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { claim, complete } from '@/lib/agent/api';
import type { ClaimedTask } from '@/lib/agent/protocol';
import { ValidationError } from '@/lib/errors';
import { createUpscaleJob, renderAgain } from '@/lib/jobs/commands';
import { getJobDetail } from '@/lib/jobs/read';
import { checkUpscaleImages } from '@/lib/jobs/upscale';
import { frameKey } from '@/lib/storage/keys';
import { completeSceneUpload, startSceneUpload } from '@/lib/uploads/scene-upload';

import { fakeStorage, type FakeStorage } from '../support/fake-storage';

import { at, machineCtx, makeJob, makeMachine, makeUser, openDb, resetDb, skipProbes, T0, userCtx, type TestMachine, type UserActor } from './support';

const db = openDb();
let storage: FakeStorage;
let ana: UserActor;

beforeEach(async () => {
  await resetDb(db);
  storage = fakeStorage();
  ana = await makeUser(db, 'ana@example.com', 'ARTIST');
});

afterAll(async () => {
  await db.$disconnect();
});

const agentOf = (machine: TestMachine, now = T0) => ({ ...machineCtx(db, machine, now), storage });

async function claimAs(machine: TestMachine, now: Date, upscale = true): Promise<ClaimedTask | null> {
  return (await claim(agentOf(machine, now), { upscale })).task;
}

/** O render de um bloco: a imagem principal (PNG) e um AOV (EXR) de cada frame, já no R2. */
function renderFiles(jobNumber: number, frames: readonly number[]) {
  return frames.flatMap((frame) => {
    const pad = String(frame).padStart(4, '0');
    return [
      { name: `shot${pad}.png`, bytes: 100, frame, key: frameKey(jobNumber, `shot${pad}.png`) },
      { name: `AOV/shot_AOV_Z${pad}.exr`, bytes: 900, frame, key: frameKey(jobNumber, `AOV/shot_AOV_Z${pad}.exr`) },
    ];
  });
}

describe('a render job with upscale', () => {
  it('creates the upscale tasks when the last block finishes, stays RENDERING until they are done, and keeps the originals', async () => {
    const job = await makeJob(userCtx(db, ana, T0), { name: 'Comet', frames: '1-4', chunkSize: 2, submit: true, upscale: 2 });
    await skipProbes(db);
    const machine = await makeMachine(db, 'TOWER-UP');

    const first = await claimAs(machine, at(1));
    expect(first?.kind).toBe('RENDER');
    await complete(agentOf(machine, at(10)), first?.id ?? '', { framesDone: 2, renderSeconds: 9, files: renderFiles(job.number, [1, 2]) });
    expect(await db.task.count({ where: { jobId: job.id, kind: 'UPSCALE' } })).toBe(0);

    const second = await claimAs(machine, at(11));
    await complete(agentOf(machine, at(20)), second?.id ?? '', { framesDone: 2, renderSeconds: 9, files: renderFiles(job.number, [3, 4]) });
    // O último bloco terminou: o upscale nasce na mesma transação, e o job não chega a ficar DONE.
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id }, select: { status: true } })).toEqual({ status: 'RENDERING' });
    const upTasks = await db.task.findMany({ where: { jobId: job.id, kind: 'UPSCALE' }, select: { frameStart: true, frameEnd: true, frameCount: true, index: true } });
    expect(upTasks).toEqual([{ frameStart: 1, frameEnd: 4, frameCount: 4, index: 3 }]);
    expect(await db.jobEvent.findFirst({ where: { jobId: job.id, kind: 'upscale.queued' }, select: { message: true } })).toEqual({ message: 'Upscale 2×: 4 images in 1 task.' });
    expect(await db.delivery.count({ where: { jobId: job.id } })).toBe(0);

    // O agente de antes (sem `upscale` no `claim`) não recebe a tarefa; o novo, sim, com as imagens principais.
    expect(await claimAs(await makeMachine(db, 'TOWER-OLD'), at(21), false)).toBeNull();
    const up = await claimAs(machine, at(22));
    expect(up).toMatchObject({ kind: 'UPSCALE', frames: { start: 1, end: 4, count: 4 }, upscale: { scale: 2, model: 'remacri-4x', outputPrefix: 'upscaled/', fromScene: false } });
    expect(up?.upscale?.inputs.map((input) => [input.name, input.frame])).toEqual([
      ['shot0001.png', 1],
      ['shot0002.png', 2],
      ['shot0003.png', 3],
      ['shot0004.png', 4],
    ]);
    expect(up?.upscale?.inputs.every((input) => input.url?.includes(`frames/job-${job.number}/shot`) === true)).toBe(true);
    const detail = await getJobDetail({ ...userCtx(db, ana, at(23)), storage }, { number: job.number });
    expect(detail).toMatchObject({ statusLabel: 'Upscaling', upscale: '2× (Remacri)' });
    expect(detail?.framesView.groups.map((group) => group.label)).toEqual(['Scene analysis', 'Frames 1-2', 'Frames 3-4', 'Upscale 1-4']);

    const upscaled = [1, 2, 3, 4].map((frame) => {
      const name = `upscaled/shot${String(frame).padStart(4, '0')}.png`;
      return { name, bytes: 400, frame, key: frameKey(job.number, name) };
    });
    await complete(agentOf(machine, at(60)), up?.id ?? '', { framesDone: 4, renderSeconds: 30, files: upscaled });
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id }, select: { status: true, framesDone: true } })).toEqual({ status: 'DONE', framesDone: 4 });
    // Os dois ficam: o original e o aumentado (e o AOV). A entrega no Drive entra na fila agora.
    const names = (await db.outputFile.findMany({ where: { jobId: job.id }, select: { name: true }, orderBy: { name: 'asc' } })).map((row) => row.name);
    expect(names.filter((name) => name.startsWith('upscaled/'))).toHaveLength(4);
    expect(names.filter((name) => /^shot\d{4}\.png$/u.test(name))).toHaveLength(4);
    expect(await db.delivery.count({ where: { jobId: job.id } })).toBe(1);
    // O visor continua nas imagens originais (as de `upscaled/` ficam fora da faixa).
    const done = await getJobDetail({ ...userCtx(db, ana, at(61)), storage }, { number: job.number });
    expect(done?.images.map((image) => image.name)).toEqual(['shot0001.png', 'shot0002.png', 'shot0003.png', 'shot0004.png']);
  });

  it('with no PNG, JPG or WebP main image, skips the upscale and says why', async () => {
    const job = await makeJob(userCtx(db, ana, T0), { name: 'EXR only', frames: '1-2', chunkSize: 10, submit: true, upscale: 4 });
    await skipProbes(db);
    const machine = await makeMachine(db, 'TOWER-EXR');
    const task = await claimAs(machine, at(1));
    const files = [1, 2].map((frame) => ({ name: `shot000${frame}.exr`, bytes: 100, frame, key: null }));
    await complete(agentOf(machine, at(10)), task?.id ?? '', { framesDone: 2, renderSeconds: 9, files });
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id }, select: { status: true } })).toEqual({ status: 'DONE' });
    expect(await db.jobEvent.findFirst({ where: { jobId: job.id, kind: 'upscale.skipped' }, select: { message: true } })).toEqual({ message: 'No upscale: the render has no PNG, JPG or WebP main image.' });
  });

  it('Render again keeps the upscale', async () => {
    const job = await makeJob(userCtx(db, ana, T0), { name: 'Again', frames: '1-2', submit: true, upscale: 4, sceneKey: 'file:/tmp/again.c4d' });
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id }, select: { upscale: true, upscaleModel: true, kind: true } })).toEqual({ upscale: 4, upscaleModel: 'remacri-4x', kind: 'RENDER' });
    const again = await renderAgain(userCtx(db, ana, at(5)), { number: job.number });
    expect(await db.job.findUniqueOrThrow({ where: { id: again.id }, select: { upscale: true, upscaleModel: true } })).toEqual({ upscale: 4, upscaleModel: 'remacri-4x' });
  });
});

describe('the standalone upscale job', () => {
  it('checks the images: at the top of the zip, no two that become the same PNG', () => {
    expect(checkUpscaleImages(['b.png', 'a.JPG', 'folder/c.png', '.hidden.png', 'notes.txt'])).toEqual(['a.JPG', 'b.png']);
    expect(() => checkUpscaleImages(['folder/c.png'])).toThrow(ValidationError);
    expect(() => checkUpscaleImages(['a.jpg', 'a.png'])).toThrow(/Two images would become a\.png/u);
  });

  it('is created at the end of the zip upload, already queued, and runs in blocks of 10 images from the zip', async () => {
    const images = Array.from({ length: 23 }, (_, i) => `img${String(i + 1).padStart(3, '0')}.jpg`);
    const started = await startSceneUpload({ db, user: ana, now: T0, storage }, { fileName: 'Fotos.zip', sizeBytes: 5 * 1024 * 1024, thumbBytes: null });
    const upload = await db.sceneUpload.findUniqueOrThrow({ where: { id: started.id } });
    storage.uploadPart(upload.uploadId ?? '', 1, 5 * 1024 * 1024);
    const created = await completeSceneUpload(
      { db, user: ana, now: at(1), storage },
      { id: started.id, parts: [{ partNumber: 1, etag: '"e"' }], sceneFile: 'Fotos.zip', name: null, upscale: { scale: 4, images: [...images].reverse(), priority: 60 } },
    );
    expect(created.status).toBe('QUEUED');
    const job = await db.job.findUniqueOrThrow({ where: { id: created.id }, select: { kind: true, name: true, upscale: true, frameCount: true, sceneFile: true, upscaleInputs: true, priority: true } });
    expect(job).toMatchObject({ kind: 'UPSCALE', name: 'Fotos', upscale: 4, frameCount: 23, sceneFile: 'img001.jpg', priority: 60 });
    expect(job.upscaleInputs).toEqual(images);
    expect(await db.task.findMany({ where: { jobId: created.id }, orderBy: { index: 'asc' }, select: { kind: true, frameStart: true, frameEnd: true } })).toEqual([
      { kind: 'UPSCALE', frameStart: 0, frameEnd: 9 },
      { kind: 'UPSCALE', frameStart: 10, frameEnd: 19 },
      { kind: 'UPSCALE', frameStart: 20, frameEnd: 22 },
    ]);

    const machine = await makeMachine(db, 'TOWER-ZIP');
    const task = await claimAs(machine, at(2));
    expect(task).toMatchObject({ kind: 'UPSCALE', upscale: { scale: 4, outputPrefix: '', fromScene: true } });
    expect(task?.upscale?.inputs.map((input) => input.name)).toEqual(images.slice(0, 10));
    expect(task?.upscale?.inputs.every((input) => input.url === null)).toBe(true);
    expect(task?.job.scene.url).not.toBeNull();

    const files = images.slice(0, 10).map((name, i) => ({ name: name.replace(/\.jpg$/u, '.png'), bytes: 50, frame: i, key: null }));
    await complete(agentOf(machine, at(30)), task?.id ?? '', { framesDone: 10, renderSeconds: 20, files });
    const detail = await getJobDetail({ ...userCtx(db, ana, at(31)), storage }, { number: created.number });
    expect(detail).toMatchObject({ kind: 'UPSCALE', frames: '23 images', progressLabel: '10 / 23 images', actions: { again: null } });
    expect(detail?.framesView.groups.map((group) => [group.label, group.count])).toEqual([
      ['Images 1-10', '10 / 10 images'],
      ['Images 11-20', '0 / 10 images'],
      ['Images 21-23', '0 / 3 images'],
    ]);
  });

  it('a standalone job is created by the command too, and refuses a .c4d upload', async () => {
    const created = await createUpscaleJob(userCtx(db, ana, T0), { name: 'Cmd', sceneFile: 'x.zip', sceneKey: 'file:/tmp/x.zip', images: ['a.png', 'b.png'], scale: 2 });
    expect(await db.task.count({ where: { jobId: created.id, kind: 'UPSCALE' } })).toBe(1);
    const started = await startSceneUpload({ db, user: ana, now: T0, storage }, { fileName: 'scene.c4d', sizeBytes: 1024, thumbBytes: null });
    const upload = await db.sceneUpload.findUniqueOrThrow({ where: { id: started.id } });
    storage.uploadPart(upload.uploadId ?? '', 1, 1024);
    await expect(
      completeSceneUpload({ db, user: ana, now: T0, storage }, { id: started.id, parts: [{ partNumber: 1, etag: '"e"' }], sceneFile: 'scene.c4d', upscale: { scale: 2, images: ['a.png'] } }),
    ).rejects.toThrow(/takes a \.zip of images/u);
  });
});
