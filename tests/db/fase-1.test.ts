/**
 * O MARCO 6 NO BANCO DE VERDADE (fechar a Fase 1), com um bucket de mentira:
 *
 *   - apagar: só o job parado, do dono ou do admin; vai tudo do banco, e os frames, a cena e o thumb
 *     para a lixeira — a cena e o thumb só quando nenhum outro job usa; a lixeira esvazia no R2 e
 *     poupa a chave que voltou a ser usada;
 *   - "Render again": o job novo com a mesma cena, de quem pediu, já mandado; o teto da prioridade;
 *     a cena que saiu do R2; o rascunho;
 *   - "máquina caiu": só torre ligada e já ouvida, depois de 10 min; uma vez por queda; de novo depois
 *     de voltar e cair.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import type { Ctx } from '@/lib/ctx';
import { ConflictError, ForbiddenError } from '@/lib/errors';
import { createJob, deleteJob, renderAgain, runJobAction } from '@/lib/jobs/commands';
import { getJobDetail, listJobs } from '@/lib/jobs/read';
import { sceneDownloadUrl } from '@/lib/jobs/scene-download';
import { DOWN_AFTER_MINUTES, findDownMachines, markDownAlerted } from '@/lib/machines/down-alert';
import { emptyTrash } from '@/lib/storage/trash';

import { fakeStorage, type FakeStorage } from '../support/fake-storage';

import { at, makeMachine, makeUser, openDb, resetDb, systemCtx, T0, type UserActor } from './support';

const db = openDb();

let storage: FakeStorage;
let admin: UserActor;
let ana: UserActor;
let bia: UserActor;

beforeEach(async () => {
  await resetDb(db);
  storage = fakeStorage();
  admin = await makeUser(db, 'admin@example.com', 'ADMIN');
  ana = await makeUser(db, 'ana@example.com', 'ARTIST');
  bia = await makeUser(db, 'bia@example.com', 'ARTIST');
});

afterAll(async () => {
  await db.$disconnect();
});

const ctxOf = (user: UserActor, now = T0): Ctx => ({ db, user, now, storage });

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

/** Um job "do R2": a cena e o thumb no bucket, frames digitados, mandado, com 2 frames guardados. */
async function storedJob(owner: UserActor, scene = 'cenas/abc/CENA04.c4d', thumb = 'thumbs/abc.jpg') {
  storage.putObject(scene, 1000);
  storage.putObject(thumb, 10);
  const job = await renderAgainSource(owner, scene, thumb);
  const task = await db.task.findFirstOrThrow({ where: { jobId: job.id, kind: 'RENDER' } });
  for (const frame of [1, 2]) {
    const key = `frames/job-${job.number}/shot000${frame}.png`;
    storage.putObject(key, 100);
    await db.outputFile.create({ data: { jobId: job.id, taskId: task.id, frame, name: `shot000${frame}.png`, bytes: 100n, key } });
  }
  return job;
}

async function renderAgainSource(owner: UserActor, scene: string, thumb: string) {
  return createJob(ctxOf(owner), { name: 'CENA04', sceneFile: 'CENA04.c4d', sceneKey: scene, frames: '1-20', chunkSize: 10, priority: 60, submit: true }, { thumbKey: thumb });
}

async function trashKeys(): Promise<string[]> {
  return (await db.storageTrash.findMany({ orderBy: { key: 'asc' } })).map((row) => row.key);
}

/** As miniaturas dos dois PNGs do job (16/10/2026), que vão para a lixeira junto com eles. */
async function previewKeys(job: { readonly id: string; readonly number: number }): Promise<string[]> {
  return (await db.outputFile.findMany({ where: { jobId: job.id }, orderBy: { name: 'asc' }, select: { id: true } })).map((output) => `previews/job-${job.number}/${output.id}.webp`);
}

describe('deleting a job', () => {
  it('only a paused, canceled or done job — not one that is queued, renders or failed', async () => {
    const job = await storedJob(ana);
    expect(await rejection(deleteJob(ctxOf(ana), { number: job.number }))).toMatchObject({ reason: 'JOB_NOT_DELETABLE' });
    await db.job.update({ where: { id: job.id }, data: { status: 'FAILED' } });
    expect(await rejection(deleteJob(ctxOf(ana), { number: job.number }))).toMatchObject({ reason: 'JOB_NOT_DELETABLE' });
    await db.job.update({ where: { id: job.id }, data: { status: 'DONE' } });
    await expect(deleteJob(ctxOf(ana), { number: job.number })).resolves.toMatchObject({ number: job.number });
    // Apagado de novo: não existe mais.
    expect(await rejection(deleteJob(ctxOf(ana), { number: job.number }))).toMatchObject({ code: 'NOT_FOUND' });
  });

  it('waits for the machines and for the Drive delivery', async () => {
    const job = await storedJob(ana);
    await runJobAction(ctxOf(ana), { number: job.number, action: 'pause' });
    const machine = await makeMachine(db, 'TOWER');
    await db.task.updateMany({ where: { jobId: job.id, kind: 'RENDER', index: 1 }, data: { status: 'RUNNING', machineId: machine.id, leaseUntil: at(180) } });
    expect(await rejection(deleteJob(ctxOf(ana), { number: job.number }))).toMatchObject({ reason: 'JOB_STILL_RUNNING' });
    await db.task.updateMany({ where: { jobId: job.id, status: 'RUNNING' }, data: { status: 'QUEUED', machineId: null, leaseUntil: null } });
    await db.delivery.create({ data: { jobId: job.id, status: 'DELIVERING', requestedAt: T0, nextAttemptAt: T0 } });
    expect(await rejection(deleteJob(ctxOf(ana), { number: job.number }))).toMatchObject({ reason: 'JOB_DELIVERING' });
  });

  it('only the owner or an admin', async () => {
    const job = await storedJob(ana);
    await runJobAction(ctxOf(ana), { number: job.number, action: 'cancel' });
    expect(await rejection(deleteJob(ctxOf(bia), { number: job.number }))).toBeInstanceOf(ForbiddenError);
    await expect(deleteJob(ctxOf(admin), { number: job.number })).resolves.toMatchObject({ files: 4 });
  });

  it('hides the job, keeps its tasks for the report, and sends the frames, the scene and the thumb to the trash', async () => {
    const job = await storedJob(ana);
    const previews = await previewKeys(job);
    await runJobAction(ctxOf(ana), { number: job.number, action: 'pause' });
    const result = await deleteJob(ctxOf(ana), { number: job.number });
    expect(result).toEqual({ number: job.number, files: 4 });
    expect(await trashKeys()).toEqual(['cenas/abc/CENA04.c4d', `frames/job-${job.number}/shot0001.png`, `frames/job-${job.number}/shot0002.png`, ...previews, 'thumbs/abc.jpg'].sort());
    expect((await db.job.findUniqueOrThrow({ where: { id: job.id } })).deletedAt).toEqual(T0);
    expect(await db.task.count({ where: { jobId: job.id } })).toBeGreaterThan(0);
    expect(await db.task.count({ where: { jobId: job.id, status: 'QUEUED' } })).toBe(0);
    expect(await db.outputFile.count()).toBe(0);
    expect((await listJobs(ctxOf(ana))).rows).toEqual([]);
    expect(await getJobDetail(ctxOf(ana), { number: job.number })).toBeNull();
  });

  it('keeps the scene and the thumb in the bucket while another job (a Render again) uses them', async () => {
    const job = await storedJob(ana);
    const previews = await previewKeys(job);
    const again = await renderAgain(ctxOf(bia), { number: job.number, frames: '21-30' });
    await runJobAction(ctxOf(ana), { number: job.number, action: 'cancel' });
    await deleteJob(ctxOf(ana), { number: job.number });
    expect(await trashKeys()).toEqual([`frames/job-${job.number}/shot0001.png`, `frames/job-${job.number}/shot0002.png`, ...previews].sort());
    await runJobAction(ctxOf(bia), { number: again.number, action: 'cancel' });
    await deleteJob(ctxOf(bia), { number: again.number });
    expect(await trashKeys()).toContain('cenas/abc/CENA04.c4d');
  });

  it('the worker empties the trash in the bucket, and spares a key that is in use again', async () => {
    const job = await storedJob(ana);
    await runJobAction(ctxOf(ana), { number: job.number, action: 'cancel' });
    await deleteJob(ctxOf(ana), { number: job.number });
    // Um "Render again" que nasceu no meio, de outro job com a mesma cena.
    await renderAgainSource(bia, 'cenas/abc/CENA04.c4d', 'thumbs/other.jpg');
    const round = await emptyTrash(systemCtx(db, T0), storage);
    // 2 frames, o thumb e as 2 miniaturas (que nunca foram feitas: apagar o que não existe dá certo).
    expect(round).toEqual({ removed: 5, kept: 1, failed: 0, error: null });
    expect(await trashKeys()).toEqual([]);
    expect(storage.objects.has('cenas/abc/CENA04.c4d')).toBe(true);
    expect(storage.objects.has(`frames/job-${job.number}/shot0001.png`)).toBe(false);
    expect(storage.objects.has('thumbs/abc.jpg')).toBe(false);
  });

  it('a bucket error keeps the row for the next round', async () => {
    await db.storageTrash.create({ data: { key: 'frames/job-9/a.png' } });
    const broken = { ...storage, remove: () => Promise.reject(new Error('R2 down')) };
    expect(await emptyTrash(systemCtx(db, T0), broken)).toEqual({ removed: 0, kept: 0, failed: 1, error: 'R2 down' });
    expect(await trashKeys()).toEqual(['frames/job-9/a.png']);
  });
});

describe('Download scene (15/10/2026)', () => {
  it('signs a one-hour link to the scene as it was uploaded, for everyone who sees the job', async () => {
    const job = await storedJob(ana);
    expect(await sceneDownloadUrl(ctxOf(ana), { number: job.number })).toBe('fake://get/cenas/abc/CENA04.c4d?expires=3600');
    expect(await sceneDownloadUrl(ctxOf(admin), { number: job.number })).toContain('cenas/abc/CENA04.c4d');
    expect(await sceneDownloadUrl(ctxOf(bia), { number: job.number })).toContain('cenas/abc/CENA04.c4d');
    expect((await getJobDetail(ctxOf(bia), { number: job.number }))?.actions.downloadScene).toBe(true);
    storage.objects.delete('cenas/abc/CENA04.c4d');
    expect(await rejection(sceneDownloadUrl(ctxOf(ana), { number: job.number }))).toMatchObject({ reason: 'SCENE_GONE' });
  });

  it('says so when the job has no scene in the farm storage', async () => {
    const job = await createJob(ctxOf(ana), { name: 'Local', sceneFile: 'l.c4d', sceneKey: 'file:/tmp/l.c4d' });
    expect(await rejection(sceneDownloadUrl(ctxOf(ana), { number: job.number }))).toMatchObject({ reason: 'NO_SCENE' });
  });
});

describe('Render again', () => {
  it('makes a new job with the same scene, owned by whoever asked, already sent', async () => {
    const job = await storedJob(ana);
    const again = await renderAgain(ctxOf(bia), { number: job.number });
    const row = await db.job.findUniqueOrThrow({ where: { id: again.id }, include: { owner: true, events: true } });
    // O bloco é o padrão de hoje (1 frame por tarefa, 16/10/2026), e não os 10 do job de antes.
    expect(row).toMatchObject({ name: 'CENA04', sceneKey: 'cenas/abc/CENA04.c4d', thumbKey: 'thumbs/abc.jpg', frameList: '1-20', chunkSize: 1, priority: 60, status: 'QUEUED' });
    expect(row.owner.email).toBe('bia@example.com');
    expect(row.events.map((event) => event.message)).toContain(`Renders the scene of job #${job.number} again.`);
    expect(await db.jobEvent.count({ where: { jobId: job.id, kind: 'job.again' } })).toBe(1);
    expect(again.from).toBe(job.number);
  });

  it('takes new frames, chunk, name and priority, and caps the priority of an artist', async () => {
    const job = await storedJob(admin);
    await db.job.update({ where: { id: job.id }, data: { priority: 90 } });
    const plain = await renderAgain(ctxOf(ana), { number: job.number });
    expect((await db.job.findUniqueOrThrow({ where: { id: plain.id } })).priority).toBe(75);
    const custom = await renderAgain(ctxOf(ana), { number: job.number, name: 'CENA04 fix', frames: '5-8', chunkSize: 2, priority: 70 });
    expect(await db.job.findUniqueOrThrow({ where: { id: custom.id } })).toMatchObject({ name: 'CENA04 fix', frameList: '5-8', chunkSize: 2, priority: 70 });
    expect(await rejection(renderAgain(ctxOf(ana), { number: job.number, priority: 90 }))).toBeInstanceOf(ForbiddenError);
  });

  it('empty frames: the frames of the job before, always explicit (14/10/2026)', async () => {
    const job = await storedJob(ana);
    const again = await renderAgain(ctxOf(ana), { number: job.number, frames: '' });
    expect(await db.job.findUniqueOrThrow({ where: { id: again.id } })).toMatchObject({ framesFromScene: false, frameList: '1-20', frameCount: 20 });
  });

  it('brings the analysis along: the same scene is not read again, and the render tasks go first', async () => {
    const job = await storedJob(ana);
    const probe = { ok: true, render: { largura: 1920, altura: 1080, frames: { modo: 'all', inicio: 1, fim: 20, passo: 1 } } };
    await db.job.update({ where: { id: job.id }, data: { probe, probeAt: T0 } });
    const again = await renderAgain(ctxOf(ana), { number: job.number });
    expect(await db.job.findUniqueOrThrow({ where: { id: again.id } })).toMatchObject({ probeAt: T0, probe, status: 'QUEUED' });
    expect(await db.task.findFirstOrThrow({ where: { jobId: again.id, kind: 'PROBE' } })).toMatchObject({ status: 'DONE' });
  });

  it('a job that never had frames (its analysis never finished) asks for them', async () => {
    storage.putObject('cenas/x/X.c4d', 1000);
    const job = await createJob(ctxOf(ana), { name: 'X', sceneFile: 'X.c4d', sceneKey: 'cenas/x/X.c4d', submit: true });
    await runJobAction(ctxOf(ana), { number: job.number, action: 'cancel' });
    expect(await rejection(renderAgain(ctxOf(ana), { number: job.number }))).toMatchObject({ reason: 'NO_FRAMES' });
    const again = await renderAgain(ctxOf(ana), { number: job.number, frames: '1-4' });
    expect(await db.job.findUniqueOrThrow({ where: { id: again.id } })).toMatchObject({ frameList: '1-4', probeAt: null });
  });

  it('says to upload again when the scene left the bucket (the 30-day rule)', async () => {
    const job = await storedJob(ana);
    storage.objects.delete('cenas/abc/CENA04.c4d');
    const error = await rejection(renderAgain(ctxOf(ana), { number: job.number }));
    expect(error).toBeInstanceOf(ConflictError);
    expect(error).toMatchObject({ reason: 'SCENE_GONE' });
  });

  it('not from a draft', async () => {
    const draft = await createJob(ctxOf(ana), { name: 'D', sceneFile: 'D.c4d', sceneKey: 'cenas/d/D.c4d' });
    expect(await rejection(renderAgain(ctxOf(ana), { number: draft.number }))).toMatchObject({ reason: 'JOB_IS_DRAFT' });
  });
});

describe('machine-down email', () => {
  const minutes = (value: number): Date => new Date(T0.getTime() + value * 60_000);

  async function tower(name: string, data: { lastSeenAt?: Date | null; enabled?: boolean; kind?: 'TOWER' | 'CLOUD' | 'MAC' } = {}) {
    const machine = await makeMachine(db, name, { enabled: data.enabled ?? true });
    await db.machine.update({ where: { id: machine.id }, data: { lastSeenAt: data.lastSeenAt === undefined ? T0 : data.lastSeenAt, kind: data.kind ?? 'TOWER' } });
    return machine;
  }

  it('only towers that are on in the panel, were heard before, and are silent for 10 minutes', async () => {
    await tower('TOWER-01');
    await tower('CLOUD-10', { lastSeenAt: minutes(5) });
    await tower('OFF-IN-PANEL', { enabled: false });
    await tower('NEVER-SEEN', { lastSeenAt: null });
    await tower('CLOUD-VM', { kind: 'CLOUD' });
    await tower('A-MAC', { kind: 'MAC' });
    expect(await findDownMachines(systemCtx(db, minutes(DOWN_AFTER_MINUTES - 1)))).toEqual([]);
    expect((await findDownMachines(systemCtx(db, minutes(DOWN_AFTER_MINUTES + 1)))).map((machine) => machine.name)).toEqual(['TOWER-01']);
    expect((await findDownMachines(systemCtx(db, minutes(16)))).map((machine) => machine.name).sort()).toEqual(['TOWER-01', 'CLOUD-10'].sort());
  });

  it('once per drop, and again after it comes back and drops again', async () => {
    const machine = await tower('TOWER-01');
    const first = await findDownMachines(systemCtx(db, minutes(11)));
    await markDownAlerted(systemCtx(db, minutes(11)), first);
    expect(await findDownMachines(systemCtx(db, minutes(30)))).toEqual([]);
    await db.machine.update({ where: { id: machine.id }, data: { lastSeenAt: minutes(40) } });
    expect(await findDownMachines(systemCtx(db, minutes(45)))).toEqual([]);
    expect((await findDownMachines(systemCtx(db, minutes(51)))).map((machine) => machine.name)).toEqual(['TOWER-01']);
  });
});
