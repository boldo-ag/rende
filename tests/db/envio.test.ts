/**
 * O ENVIO NO BANCO DE VERDADE (marco 4), com um bucket de mentira (`tests/support/fake-storage.ts`):
 *
 *   - do upload ao job: o job nasce DRAFT, com o MESMO id do envio, o probe e o thumb; o "complete"
 *     repetido devolve o mesmo job; o envio de outra pessoa é 404; o tamanho errado não vira job;
 *   - o `claim` manda o link da cena (e diz que as saídas sobem); o `upload-urls` só para quem segura
 *     a tarefa, só dentro de `frames/job-<n>/`; o `complete` só aceita a chave certa;
 *   - o rascunho: mandar antes do probe (frames da cena), frames digitados esperando a cena, o take, e
 *     o BLOQUEIO da textura faltando em material padrão — no "Render" e no probe de um job já mandado.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { claim, complete, release, uploadUrls } from '@/lib/agent/api';
import type { ClaimedTask } from '@/lib/agent/protocol';
import { ConflictError, NotFoundError, ValidationError } from '@/lib/errors';
import { createJob, renderAgain, runJobAction } from '@/lib/jobs/commands';
import { getJobDraft, sendDraft } from '@/lib/jobs/draft';
import { getJobDetail, listJobs } from '@/lib/jobs/read';
import { thumbKey } from '@/lib/storage/keys';
import { abortSceneUpload, completeSceneUpload, signSceneThumb, signSceneUploadParts, startSceneUpload } from '@/lib/uploads/scene-upload';

import { fakeStorage, type FakeStorage } from '../support/fake-storage';

import { at, machineCtx, makeMachine, makeUser, openDb, resetDb, T0, type TestMachine, type UserActor } from './support';

const db = openDb();
const PROBE_OK: unknown = JSON.parse(readFileSync(join(__dirname, '..', 'fixtures', 'probe-v3-teste.json'), 'utf8'));
const PROBE_BLOCKED: unknown = JSON.parse(readFileSync(join(__dirname, '..', 'fixtures', 'probe-v3-bloqueio.json'), 'utf8'));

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

const ctxOf = (user: UserActor, now = T0) => ({ db, user, now, storage });
const agentOf = (machine: TestMachine, now = T0) => ({ ...machineCtx(db, machine, now), storage });

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

/** Um envio inteiro: começa, "sobe" as partes no bucket de mentira, sobe o thumb e fecha. */
async function uploadAs(user: UserActor, options: { size?: number; thumb?: boolean; sceneFile?: string } = {}) {
  const size = options.size ?? 40 * 1024 * 1024;
  const started = await startSceneUpload(ctxOf(user), { fileName: 'CENA04.zip', sizeBytes: size, thumbBytes: options.thumb === false ? null : 2048 });
  const upload = await db.sceneUpload.findUniqueOrThrow({ where: { id: started.id } });
  const parts = [];
  for (let part = 1; part <= started.parts; part += 1) {
    const bytes = Math.min(started.partBytes, size - (part - 1) * started.partBytes);
    storage.uploadPart(upload.uploadId ?? '', part, bytes);
    parts.push({ partNumber: part, etag: `"etag-${part}"` });
  }
  if (options.thumb !== false) storage.putObject(thumbKey(started.id), 2048, 'image/jpeg');
  const job = await completeSceneUpload(ctxOf(user), { id: started.id, parts, sceneFile: options.sceneFile ?? 'CENA04/CENA04.c4d', name: null });
  return { started, job };
}

async function claimAs(machine: TestMachine, now: Date): Promise<ClaimedTask> {
  const task = (await claim(agentOf(machine, now), {})).task;
  if (task === null) throw new Error(`${machine.name} got no task`);
  return task;
}

/** O probe da máquina, com o JSON de verdade de uma das cenas de teste. */
async function finishProbe(machine: TestMachine, probe: unknown, now: Date): Promise<void> {
  const task = await claimAs(machine, now);
  expect(task.kind).toBe('PROBE');
  await complete(agentOf(machine, now), task.id, { framesDone: 0, renderSeconds: 5, files: [], probe });
}

describe('from the upload to the job', () => {
  it('opens a multipart under cenas/<id>/, signs only its own parts, and creates the DRAFT job with the same id', async () => {
    const started = await startSceneUpload(ctxOf(ana), { fileName: 'CENA 04.zip', sizeBytes: 40 * 1024 * 1024, thumbBytes: 2048 });
    expect(started).toMatchObject({ partBytes: 16 * 1024 * 1024, parts: 3 });
    expect(started.thumbUrl).toBe(`fake://put/thumbs/${started.id}.jpg?type=image/jpeg&bytes=2048&expires=600`);
    const row = await db.sceneUpload.findUniqueOrThrow({ where: { id: started.id } });
    expect(row.key).toBe(`cenas/${started.id}/CENA_04.zip`);

    const { urls } = await signSceneUploadParts(ctxOf(ana), { id: started.id, partNumbers: [1, 2, 3] });
    expect(urls.map((url) => url.url)).toEqual([1, 2, 3].map((part) => `fake://part/cenas/${started.id}/CENA_04.zip?upload=${row.uploadId}&part=${part}&expires=1800`));
    expect(await rejection(signSceneUploadParts(ctxOf(ana), { id: started.id, partNumbers: [4] }))).toBeInstanceOf(ValidationError);
    // Outra artista não assina nada do envio da Ana (nem sabe que ele existe).
    expect(await rejection(signSceneUploadParts(ctxOf(bia), { id: started.id, partNumbers: [1] }))).toBeInstanceOf(NotFoundError);
    expect(await rejection(signSceneThumb(ctxOf(bia), { id: started.id, bytes: 100 }))).toBeInstanceOf(NotFoundError);
    // O admin pode.
    expect((await signSceneUploadParts(ctxOf(admin), { id: started.id, partNumbers: [1] })).urls).toHaveLength(1);
  });

  it('creates the job at the end: DRAFT, the probe task, the thumb, the scene file inside the zip', async () => {
    const { started, job } = await uploadAs(ana);
    expect(job).toMatchObject({ id: started.id, number: 1, status: 'DRAFT' });
    const row = await db.job.findUniqueOrThrow({ where: { id: started.id }, include: { tasks: true, upload: true } });
    expect(row).toMatchObject({ name: 'CENA04', sceneFile: 'CENA04/CENA04.c4d', sceneKey: `cenas/${started.id}/CENA04.zip`, sceneBytes: BigInt(40 * 1024 * 1024), thumbKey: `thumbs/${started.id}.jpg`, ownerId: ana.id, framesFromScene: true });
    expect(row.tasks.map((task) => task.kind)).toEqual(['PROBE']);
    expect(row.upload).toMatchObject({ status: 'DONE', jobId: started.id, uploadId: null });
    // O "complete" repetido (a resposta se perdeu) devolve o mesmo job.
    expect(await completeSceneUpload(ctxOf(ana), { id: started.id, parts: [{ partNumber: 1, etag: 'x' }], sceneFile: 'CENA04/CENA04.c4d' })).toMatchObject({ id: started.id, number: 1 });
    expect(await db.job.count()).toBe(1);
  });

  it('refuses a scene path that leaves the zip, a size that does not match, and a cancelled upload', async () => {
    const started = await startSceneUpload(ctxOf(ana), { fileName: 'CENA04.zip', sizeBytes: 1000, thumbBytes: null });
    const upload = await db.sceneUpload.findUniqueOrThrow({ where: { id: started.id } });
    storage.uploadPart(upload.uploadId ?? '', 1, 999);
    expect(await rejection(completeSceneUpload(ctxOf(ana), { id: started.id, parts: [{ partNumber: 1, etag: 'e' }], sceneFile: '../evil.c4d' }))).toBeInstanceOf(ValidationError);
    const wrong = await rejection(completeSceneUpload(ctxOf(ana), { id: started.id, parts: [{ partNumber: 1, etag: 'e' }], sceneFile: 'CENA04.c4d' }));
    expect(wrong).toBeInstanceOf(ConflictError);
    expect((wrong as ConflictError).message).toContain('999 bytes, not 1000');
    expect(await db.job.count()).toBe(0);

    const other = await startSceneUpload(ctxOf(ana), { fileName: 'CENA05.zip', sizeBytes: 1000, thumbBytes: null });
    await abortSceneUpload(ctxOf(ana), { id: other.id });
    expect(await rejection(signSceneUploadParts(ctxOf(ana), { id: other.id, partNumbers: [1] }))).toBeInstanceOf(ConflictError);
  });

  it('says uploads are not configured without a bucket', async () => {
    const error = await rejection(startSceneUpload({ db, user: ana, now: T0 }, { fileName: 'a.zip', sizeBytes: 10, thumbBytes: null }));
    expect(error).toBeInstanceOf(ConflictError);
    expect((error as ConflictError).reason).toBe('UPLOADS_OFF');
  });

  it('a loose .c4d is its own scene file', async () => {
    const started = await startSceneUpload(ctxOf(ana), { fileName: 'Shot 10.c4d', sizeBytes: 100, thumbBytes: null });
    const upload = await db.sceneUpload.findUniqueOrThrow({ where: { id: started.id } });
    storage.uploadPart(upload.uploadId ?? '', 1, 100);
    const job = await completeSceneUpload(ctxOf(ana), { id: started.id, parts: [{ partNumber: 1, etag: 'e' }], sceneFile: 'whatever.c4d' });
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ sceneFile: 'Shot 10.c4d', name: 'Shot 10', sceneKey: `cenas/${started.id}/Shot_10.c4d`, thumbKey: null });
  });
});

describe('the agent and the bucket', () => {
  it('claim sends a signed link to the scene; upload-urls only for the machine that holds the task; complete keeps the keys', async () => {
    const { job } = await uploadAs(ana);
    const m1 = await makeMachine(db, 'M1');
    const m2 = await makeMachine(db, 'M2');
    const probe = await claimAs(m1, at(1));
    expect(probe.job.scene).toMatchObject({ key: `cenas/${job.id}/CENA04.zip`, url: `fake://get/cenas/${job.id}/CENA04.zip?expires=3600`, bytes: 40 * 1024 * 1024 });
    expect(probe.uploadOutputs).toBe(true);
    await complete(agentOf(m1, at(2)), probe.id, { framesDone: 0, renderSeconds: 5, files: [], probe: PROBE_OK });
    await sendDraft(ctxOf(ana, at(3)), { number: job.number, name: 'CENA04', frames: null, take: null, chunkSize: 6, priority: 50, deadline: null });

    const task = await claimAs(m1, at(4));
    expect(task.frames).toMatchObject({ start: 1, end: 6 });
    const reply = await uploadUrls(agentOf(m1, at(5)), task.id, { files: [{ name: 'rende-teste0001.png', bytes: 4096 }, { name: 'AOV\\rende-teste_AOV_Cryptomatte0001.exr', bytes: 9000 }] });
    expect(reply.files).toEqual([
      { name: 'rende-teste0001.png', key: 'frames/job-1/rende-teste0001.png', url: 'fake://put/frames/job-1/rende-teste0001.png?type=image/png&bytes=4096&expires=900', contentType: 'image/png' },
      { name: 'AOV/rende-teste_AOV_Cryptomatte0001.exr', key: 'frames/job-1/AOV/rende-teste_AOV_Cryptomatte0001.exr', url: 'fake://put/frames/job-1/AOV/rende-teste_AOV_Cryptomatte0001.exr?type=image/x-exr&bytes=9000&expires=900', contentType: 'image/x-exr' },
    ]);
    // Outra máquina, a mesma tarefa: nada.
    const stranger = await rejection(uploadUrls(agentOf(m2, at(5)), task.id, { files: [{ name: 'x.png', bytes: 1 }] }));
    expect((stranger as ConflictError).reason).toBe('TASK_NOT_HELD');
    // Fora da pasta do job: o esquema recusa antes de assinar.
    expect(await rejection(uploadUrls(agentOf(m1, at(5)), task.id, { files: [{ name: '../job-2/x.png', bytes: 1 }] }))).toBeInstanceOf(ValidationError);

    // A chave tem que ser a deste nome neste job.
    const forged = await rejection(complete(agentOf(m1, at(6)), task.id, { framesDone: 6, renderSeconds: 9, files: [{ name: 'rende-teste0001.png', bytes: 4096, frame: 1, key: 'frames/job-9/rende-teste0001.png' }] }));
    expect(forged).toBeInstanceOf(ValidationError);
    await complete(agentOf(m1, at(6)), task.id, { framesDone: 6, renderSeconds: 9, files: [{ name: 'rende-teste0001.png', bytes: 4096, frame: 1, key: 'frames/job-1/rende-teste0001.png' }] });
    expect(await db.outputFile.findFirstOrThrow({ where: { jobId: job.id } })).toMatchObject({ key: 'frames/job-1/rende-teste0001.png' });

    // Depois de entregue, a tarefa não é mais dela: nenhum link.
    expect(((await rejection(uploadUrls(agentOf(m1, at(7)), task.id, { files: [{ name: 'x.png', bytes: 1 }] }))) as ConflictError).reason).toBe('TASK_NOT_HELD');

    // A tela: o thumb e o frame PNG para a dona; nada assinado para outra artista.
    const mine = await getJobDetail(ctxOf(ana, at(8)), { number: job.number });
    expect(mine?.thumbUrl).toContain(`thumbs/${job.id}.jpg`);
    expect(mine?.images).toEqual([{ name: 'rende-teste0001.png', frame: 1, url: expect.stringContaining('frames/job-1/rende-teste0001.png') as unknown as string }]);
    const theirs = await getJobDetail(ctxOf(bia, at(8)), { number: job.number });
    expect(theirs?.thumbUrl).toBeNull();
    // Para ela, o frame aparece na lista sem imagem, e o visor não tem nada para abrir.
    expect(theirs?.images).toEqual([]);
    expect(theirs?.framesView.groups.flatMap((group) => group.frames).find((row) => row.frame === 1)).toMatchObject({ state: 'done', image: { name: 'rende-teste0001.png', url: null } });
    expect((await listJobs(ctxOf(bia, at(8)))).rows[0]?.thumbUrl).toBeNull();
    expect((await listJobs(ctxOf(admin, at(8)))).rows[0]?.thumbUrl).toContain('thumbs/');
  });

  it('without a bucket, the R2 scene goes without a link, the outputs do not upload, and upload-urls says why', async () => {
    const { job } = await uploadAs(ana);
    const m1 = await makeMachine(db, 'M1');
    const task = (await claim(machineCtx(db, m1, at(1)), {})).task;
    expect(task?.job.scene).toMatchObject({ key: `cenas/${job.id}/CENA04.zip`, url: null });
    expect(task?.job.takeInName).toBe(false);
    expect(task?.uploadOutputs).toBe(false);
    const off = await rejection(uploadUrls(machineCtx(db, m1, at(2)), task?.id ?? '', { files: [{ name: 'x.png', bytes: 1 }] }));
    expect((off as ConflictError).reason).toBe('UPLOADS_OFF');
    await release(machineCtx(db, m1, at(3)), task?.id ?? '', {});
  });
});

describe('the draft', () => {
  it('two steps (14/10/2026): nothing goes before the analysis; after it, the list says "Ready to render" and the frames are explicit', async () => {
    const { job } = await uploadAs(ana);
    const draft = await getJobDraft(ctxOf(ana), { number: job.number });
    expect(draft).toMatchObject({ number: 1, probe: 'waiting', sent: false, blocked: null, thumbUrl: expect.stringContaining('thumbs/') as unknown as string });
    expect(await getJobDraft(ctxOf(bia), { number: job.number })).toBeNull();
    expect((await listJobs(ctxOf(ana))).rows[0]).toMatchObject({ statusLabel: 'Analyzing', renderLabel: null });
    // Nem os frames da cena, nem os digitados, nem o "Send to farm": a análise vem antes.
    for (const frames of [null, '1-4']) {
      const early = await rejection(sendDraft(ctxOf(ana, at(1)), { number: 1, name: 'Shot one', frames, take: null, chunkSize: 4, priority: 60, deadline: null }));
      expect((early as ConflictError).reason).toBe('SCENE_NOT_READ');
    }
    expect(((await rejection(runJobAction(ctxOf(ana, at(1)), { number: 1, action: 'submit' }))) as ConflictError).reason).toBe('SCENE_NOT_READ');
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: 'DRAFT', tasksTotal: 0 });

    const m1 = await makeMachine(db, 'M1');
    await finishProbe(m1, PROBE_OK, at(2));
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: 'DRAFT', frameList: '1-12', frameCount: 12, tasksTotal: 0 });
    const done = await db.jobEvent.findFirstOrThrow({ where: { jobId: job.id, kind: 'probe.done' } });
    expect(done.message).toContain('frames 1-12 · 12 frames');
    // Na lista: "Ready to render", e o botão diz quantos frames. Só o dono (ou o admin) o vê.
    expect((await listJobs(ctxOf(ana))).rows[0]).toMatchObject({ statusLabel: 'Ready to render', renderLabel: 'Render 12 frames', renderWarning: null });
    expect((await listJobs(ctxOf(bia))).rows[0]).toMatchObject({ statusLabel: 'Ready to render', renderLabel: null });
    expect((await getJobDetail(ctxOf(ana), { number: 1 }))?.actions).toMatchObject({ submit: true, renderLabel: 'Render 12 frames' });
    // O botão da lista é o "submit" de sempre.
    expect(await runJobAction(ctxOf(ana, at(3)), { number: 1, action: 'submit' })).toMatchObject({ status: 'QUEUED' });
    // 1 frame por tarefa (16/10/2026): 12 frames, 12 tarefas.
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: 'QUEUED', frameList: '1-12', chunkSize: 1, tasksTotal: 12 });
  });

  it('whoever rents machines to Acme chooses who the job is for in the form: no "Render" from the list for them', async () => {
    const { job } = await uploadAs(ana);
    const m1 = await makeMachine(db, 'M1');
    await finishProbe(m1, PROBE_OK, at(1));
    await db.machine.create({ data: { name: 'ANA-TOWER', kind: 'TOWER', ownerId: ana.id } });
    expect((await listJobs(ctxOf(ana))).rows[0]).toMatchObject({ statusLabel: 'Ready to render', renderLabel: null });
    expect((await getJobDetail(ctxOf(ana), { number: job.number }))?.actions).toMatchObject({ submit: false, renderLabel: null });
    expect(((await rejection(runJobAction(ctxOf(ana, at(2)), { number: 1, action: 'submit' }))) as ConflictError).reason).toBe('CHOOSE_BILLING');
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: 'DRAFT' });
  });

  it('a scene set to Current Frame: one frame, said out loud, and it still goes (a warning, not a block)', async () => {
    const { job } = await uploadAs(ana);
    const m1 = await makeMachine(db, 'M1');
    const current = { modo: 'current', inicio: 260, fim: 260, passo: 1 };
    await finishProbe(m1, { ok: true, versaoC4D: 2026400, render: { largura: 1920, altura: 1080, frames: current }, takes: [{ nome: 'Main', atual: true, frames: current }] }, at(1));
    const draft = await getJobDraft(ctxOf(ana, at(2)), { number: job.number });
    expect(draft).toMatchObject({ sceneFrames: '260', currentFrame: 260 });
    const done = await db.jobEvent.findFirstOrThrow({ where: { jobId: job.id, kind: 'probe.done' } });
    expect(done.message).toContain('only frame 260 renders');
    const row = (await listJobs(ctxOf(ana))).rows[0];
    expect(row).toMatchObject({ renderLabel: 'Render 1 frame' });
    expect(row?.renderWarning).toContain('Current Frame');
    expect(await sendDraft(ctxOf(ana, at(3)), { number: 1, name: 'x', frames: '0-99', take: null, chunkSize: 10, priority: 50, deadline: null })).toEqual({ number: 1, status: 'QUEUED', jobs: [1] });
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ frameList: '0-99', frameCount: 100, tasksTotal: 10 });
  });

  it('after the probe: the take sets the frames, a take that is not there is refused, typed frames go', async () => {
    const { job } = await uploadAs(ana);
    const m1 = await makeMachine(db, 'M1');
    await finishProbe(m1, PROBE_OK, at(1));
    const draft = await getJobDraft(ctxOf(ana, at(2)), { number: job.number });
    expect(draft).toMatchObject({ probe: 'done', resolution: '320 × 180', sceneFrames: '1-12', blocked: null });
    expect(draft?.takes[0]).toMatchObject({ current: true, frames: '1-12' });
    expect(draft?.missingTextures[0]).toMatchObject({ materialType: 'redshift', blocks: false });
    expect(await rejection(sendDraft(ctxOf(ana, at(3)), { number: 1, name: 'x', frames: null, take: 'Wide', chunkSize: 4, priority: 50, deadline: null }))).toBeInstanceOf(ValidationError);
    expect(await rejection(sendDraft(ctxOf(ana, at(3)), { number: 1, name: 'x', frames: null, take: null, chunkSize: 4, priority: 80, deadline: null }))).toMatchObject({ status: 403 });
    expect(await rejection(sendDraft(ctxOf(bia, at(3)), { number: 1, name: 'x', frames: null, take: null, chunkSize: 4, priority: 50, deadline: null }))).toMatchObject({ status: 403 });
    await sendDraft(ctxOf(ana, at(3)), { number: 1, name: 'x', frames: '1-5', take: null, chunkSize: 2, priority: 50, deadline: null });
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ framesFromScene: false, frameList: '1-5', tasksTotal: 3 });
    // Mandado é mandado.
    expect(await rejection(sendDraft(ctxOf(ana, at(4)), { number: 1, name: 'x', frames: null, take: null, chunkSize: 2, priority: 50, deadline: null }))).toBeInstanceOf(ConflictError);
  });

  it('several takes at once (22/10/2026): one job per take, the frames of each take, the same Drive folder, the draft owner', async () => {
    const { job } = await uploadAs(ana);
    const m1 = await makeMachine(db, 'M1');
    const range = (inicio: number, fim: number) => ({ modo: 'all', inicio, fim, passo: 1 });
    const probe = {
      ok: true,
      versaoC4D: 2026400,
      render: { largura: 1920, altura: 1080, frames: range(0, 9) },
      takes: [
        { nome: 'Main', atual: true, frames: range(0, 9) },
        { nome: 'Wide', atual: false, frames: range(0, 4) },
        { nome: 'Close', atual: false, frames: range(20, 22) },
      ],
    };
    await finishProbe(m1, probe, at(1));
    // Um take que não está na cena: nada sai.
    expect(await rejection(sendDraft(ctxOf(admin, at(2)), { number: 1, name: 'Shot', frames: null, take: null, takes: ['Main', 'Nope'], chunkSize: 1, priority: 50, deadline: null }))).toBeInstanceOf(ValidationError);
    expect((await db.job.findUniqueOrThrow({ where: { id: job.id } })).status).toBe('DRAFT');

    // O admin manda o rascunho da Ana com dois takes: dois jobs, ambos da Ana.
    const sent = await sendDraft(ctxOf(admin, at(3)), { number: 1, name: 'Shot', frames: null, take: null, takes: ['Wide', 'Close'], chunkSize: 1, priority: 60, deadline: null });
    expect(sent).toEqual({ number: 1, status: 'QUEUED', jobs: [1, 2] });
    const jobs = await db.job.findMany({ orderBy: { number: 'asc' }, select: { number: true, name: true, take: true, frameList: true, frameCount: true, tasksTotal: true, ownerId: true, priority: true, takeGroup: true, deliveryFolder: true, sceneKey: true, status: true, probeAt: true } });
    expect(jobs.map((row) => [row.number, row.name, row.take, row.frameList, row.tasksTotal, row.takeGroup, row.deliveryFolder, row.status])).toEqual([
      [1, 'Shot · Wide', 'Wide', '0-4', 5, 1, 'Shot_1', 'QUEUED'],
      [2, 'Shot · Close', 'Close', '20-22', 3, 1, 'Shot_1', 'QUEUED'],
    ]);
    expect(jobs.every((row) => row.ownerId === ana.id && row.priority === 60 && row.sceneKey === jobs[0]?.sceneKey && row.probeAt !== null)).toBe(true);
    // O segundo não lê a cena de novo: a análise veio do primeiro.
    expect(await db.task.count({ where: { job: { number: 2 }, kind: 'PROBE', status: 'DONE' } })).toBe(1);
    // O agente põe o take no nome dos arquivos (`<cena>_<take>0001.png`).
    const render = await claimAs(m1, at(4));
    expect(render.job).toMatchObject({ number: 1, take: 'Wide', takeInName: true });
    // O "Render again" de um take mandado junto mantém o take no nome (28/11/2026: o #492 perdeu o `_Main`).
    const again = await renderAgain(ctxOf(ana, at(4)), { number: 2 });
    expect(await db.job.findUniqueOrThrow({ where: { number: again.number }, select: { take: true, takeGroup: true, takeInName: true } })).toEqual({ take: 'Close', takeGroup: null, takeInName: true });

    // Frames digitados valem para todos os takes.
    const second = await uploadAs(ana);
    await finishProbe(m1, probe, at(5));
    const typed = await sendDraft(ctxOf(ana, at(6)), { number: second.job.number, name: 'Again', frames: '1-2', take: null, takes: ['Main', 'Wide', 'Main'], chunkSize: 1, priority: 50, deadline: null });
    expect(typed.jobs).toHaveLength(2);
    expect(await db.job.findMany({ where: { number: { in: [...typed.jobs] } }, orderBy: { number: 'asc' }, select: { name: true, frameList: true } })).toEqual([
      { name: 'Again · Main', frameList: '1-2' },
      { name: 'Again · Wide', frameList: '1-2' },
    ]);
  });

  it('a missing texture in a standard material in use blocks "Render" and "Send to farm"', async () => {
    const { job } = await uploadAs(ana);
    const m1 = await makeMachine(db, 'M1');
    await finishProbe(m1, PROBE_BLOCKED, at(1));
    const draft = await getJobDraft(ctxOf(ana, at(2)), { number: job.number });
    expect(draft?.blocked).toContain('rende-chao-que-nao-existe.jpg');
    const blocked = await rejection(sendDraft(ctxOf(ana, at(3)), { number: 1, name: 'x', frames: null, take: null, chunkSize: 4, priority: 50, deadline: null }));
    expect((blocked as ConflictError).reason).toBe('SCENE_BLOCKED');
    expect((blocked as ConflictError).message).toContain('"Chao padrao"');
    expect(((await rejection(runJobAction(ctxOf(ana, at(3)), { number: 1, action: 'submit' }))) as ConflictError).reason).toBe('SCENE_BLOCKED');
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: 'DRAFT', tasksTotal: 0 });
  });

  it('a job created already sent (the API, dev scripts) fails right away when the probe finds a blocking texture', async () => {
    const job = await createJob(ctxOf(ana, at(1)), { name: 'x', sceneFile: 'scene.c4d', chunkSize: 4, submit: true });
    const m1 = await makeMachine(db, 'M1');
    await finishProbe(m1, PROBE_BLOCKED, at(2));
    const row = await db.job.findUniqueOrThrow({ where: { id: job.id }, include: { events: { orderBy: { createdAt: 'asc' } } } });
    expect(row).toMatchObject({ status: 'FAILED', tasksTotal: 0 });
    expect(row.events.find((event) => event.kind === 'probe.blocked')?.message).toContain('Fix it in the scene and upload again.');
    expect((await claim(agentOf(m1, at(3)), {})).task).toBeNull();
  });
});
