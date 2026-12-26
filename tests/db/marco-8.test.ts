/**
 * O MARCO 8 no banco de verdade (`npm run test:db`): o tempo de cada frame (o frame ao vivo com o
 * tempo, o `complete` que traz o que faltava, a lista do job com o mais lento), o "Download rendered
 * frames" (o zip em fluxo, só para o dono e o admin) e o "Update agent" (o admin pede, o `claim` e o
 * sinal de vida avisam, o `hello` apaga).
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { claim, complete, frame, heartbeat, hello } from '@/lib/agent/api';
import type { ClaimedTask } from '@/lib/agent/protocol';
import { ConflictError, ForbiddenError } from '@/lib/errors';
import { renderedFramesZip } from '@/lib/jobs/frames-zip';
import { getJobDetail } from '@/lib/jobs/read';
import { requestAgentUpdate } from '@/lib/machines/commands';
import { listMachines } from '@/lib/machines/read';

import { readZipEntries } from '../../agent/unzip';
import { fakeStorage } from '../support/fake-storage';
import { at, machineCtx, makeJob, makeMachine, makeUser, openDb, resetDb, skipProbes, T0, userCtx, type TestMachine, type UserActor } from './support';

const db = openDb();
let admin: UserActor;
let ana: UserActor;
let bia: UserActor;

beforeEach(async () => {
  await resetDb(db);
  admin = await makeUser(db, 'admin@example.com', 'ADMIN');
  ana = await makeUser(db, 'ana@example.com', 'ARTIST');
  bia = await makeUser(db, 'bia@example.com', 'ARTIST');
});

afterAll(async () => {
  await db.$disconnect();
});

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

async function claimAs(machine: TestMachine, now: Date): Promise<ClaimedTask> {
  const task = (await claim(machineCtx(db, machine, now), {})).task;
  if (task === null) throw new Error(`${machine.name} got no task`);
  return task;
}

const filesOf = (jobNumber: number, f: number) => {
  const pad = String(f).padStart(4, '0');
  return [
    { name: `shot${pad}.png`, bytes: 100 + f, key: `frames/job-${jobNumber}/shot${pad}.png` },
    { name: `AOV/shot_AOV_Cryptomatte${pad}.exr`, bytes: 900 + f, key: `frames/job-${jobNumber}/AOV/shot_AOV_Cryptomatte${pad}.exr` },
  ];
};

describe('the time of each frame', () => {
  it('keeps the time of a live frame, fills the missing ones at the end of the task, and the job page shows them with the slowest', async () => {
    const job = await makeJob(userCtx(db, ana, T0), { name: 'Timed', frames: '1-5', chunkSize: 5, submit: true });
    await skipProbes(db);
    const machine = await makeMachine(db, 'TOWER-TIME');
    const task = await claimAs(machine, at(1));
    // Os frames 1 e 2 ao vivo: o 1 com o tempo, o 2 sem (terminou pelos arquivos parados).
    await frame(machineCtx(db, machine, at(60)), task.id, { frame: 1, files: filesOf(job.number, 1), seconds: 50, redshiftSeconds: 40 });
    await frame(machineCtx(db, machine, at(120)), task.id, { frame: 2, files: filesOf(job.number, 2) });
    expect(await db.renderedFrame.findMany({ where: { jobId: job.id }, orderBy: { frame: 'asc' }, select: { frame: true, seconds: true, redshiftSeconds: true, machineId: true, lane: true } })).toEqual([
      { frame: 1, seconds: 50, redshiftSeconds: 40, machineId: machine.id, lane: 0 },
      { frame: 2, seconds: null, redshiftSeconds: null, machineId: machine.id, lane: 0 },
    ]);

    // O fim da tarefa: os tempos do log dos 5; o 2 ganha o dele, e 3 a 5 nascem agora.
    const timings = { redshiftLog: 'Info', startupSeconds: 20, frames: [1, 2, 3, 4, 5].map((f) => ({ frame: f, seconds: f === 4 ? 200 : 50 + f, redshiftSeconds: 40, extractSeconds: null, aovSeconds: null, beforeSeconds: null, afterSeconds: null })) };
    const files = [1, 2, 3, 4, 5].flatMap((f) => filesOf(job.number, f).map((file) => ({ ...file, frame: f })));
    await complete(machineCtx(db, machine, at(400)), task.id, { framesDone: 5, renderSeconds: 400, files, timings });
    const rows = await db.renderedFrame.findMany({ where: { jobId: job.id }, orderBy: { frame: 'asc' }, select: { frame: true, seconds: true, finishedAt: true } });
    // O 1 fica com o tempo que veio ao vivo (o do log é o mesmo frame) e a hora dele; o 2 ganha o tempo.
    expect(rows.map((row) => [row.frame, row.seconds])).toEqual([
      [1, 51],
      [2, 52],
      [3, 53],
      [4, 200],
      [5, 55],
    ]);
    expect(rows[0]?.finishedAt).toEqual(at(60));
    expect(rows[2]?.finishedAt).toEqual(at(400));

    const screen = await getJobDetail({ ...userCtx(db, ana, at(401)), storage: fakeStorage() }, { number: job.number });
    const group = screen?.framesView.groups.find((item) => item.label === 'Frames 1-5');
    expect(group?.frames.map((row) => [row.frame, row.time, row.slow, row.slowest])).toEqual([
      [1, '51 s', false, false],
      [2, '52 s', false, false],
      [3, '53 s', false, false],
      [4, '3 min 20 s', true, true],
      [5, '55 s', false, false],
    ]);
    expect(group?.frames[0]?.machine).toBe('TOWER-TIME');
    expect(screen?.framesView.stats).toEqual({ measured: 5, average: '1 min 22 s', slowest: { frame: 4, time: '3 min 20 s' } });
    expect(screen?.renderTime).toEqual({ label: 'Render time', value: '6 min 39 s' });
    expect(screen?.framesView.groups[0]?.label).toBe('Scene analysis');
  });

  it('a frame that is rendering says for how long, counted from the end of the frame before it', async () => {
    const job = await makeJob(userCtx(db, ana, T0), { name: 'Live clock', frames: '1-3', chunkSize: 3, submit: true });
    await skipProbes(db);
    const machine = await makeMachine(db, 'TOWER-CLOCK');
    const task = await claimAs(machine, at(1));
    await frame(machineCtx(db, machine, at(100)), task.id, { frame: 1, files: filesOf(job.number, 1), seconds: 99, redshiftSeconds: 80 });
    const screen = await getJobDetail(userCtx(db, ana, at(400)), { number: job.number });
    const group = screen?.framesView.groups.find((item) => item.label === 'Frames 1-3');
    expect(group?.frames.map((row) => [row.state, row.time])).toEqual([
      ['done', '1 min 39 s'],
      ['rendering', '5 min 00 s'],
      ['queued', '—'],
    ]);
    expect(group).toMatchObject({ number: 1, state: 'rendering', count: '1 / 3 frames', open: false });
    expect(group?.frames[1]?.percent).toBeNull();
    // O percentual do frame que roda (15/10/2026) chega pelo sinal de vida e enche a barra dele.
    await heartbeat(machineCtx(db, machine, at(300)), { taskId: task.id, framesDone: 1, framePercent: 40.4 });
    expect(await db.task.findUniqueOrThrow({ where: { id: task.id }, select: { framePercent: true, framePercentAt: true } })).toEqual({ framePercent: 40, framePercentAt: at(300) });
    const later = await getJobDetail(userCtx(db, ana, at(400)), { number: job.number });
    expect(later?.framesView.groups.find((item) => item.label === 'Frames 1-3')?.frames[1]?.percent).toBe(40);
    expect(group?.frames.map((row) => row.num)).toEqual(['1.1', '1.2', '1.3']);
    expect(screen?.renderTime?.label).toBe('Rendering for');
  });
});

describe('Download rendered frames', () => {
  it('streams a zip with every file already in the bucket, for everyone who sees the job', async () => {
    const storage = fakeStorage();
    const job = await makeJob(userCtx(db, ana, T0), { name: 'Zip me', frames: '1-2', chunkSize: 2, submit: true });
    await skipProbes(db);
    const machine = await makeMachine(db, 'TOWER-ZIP');
    const task = await claimAs(machine, at(1));
    expect(await rejection(renderedFramesZip({ ...userCtx(db, ana, at(2)), storage }, { number: job.number }))).toMatchObject({ reason: 'NO_FRAMES_YET' });
    for (const file of filesOf(job.number, 1)) storage.putObject(file.key, file.bytes);
    await frame(machineCtx(db, machine, at(10)), task.id, { frame: 1, files: filesOf(job.number, 1) });

    expect((await renderedFramesZip({ ...userCtx(db, bia, at(11)), storage }, { number: job.number })).bytes).toBeGreaterThan(0);
    const zip = await renderedFramesZip({ ...userCtx(db, ana, at(11)), storage }, { number: job.number });
    expect(zip.fileName).toBe(`Zip me_${job.number}_frames-so-far.zip`);
    const chunks: Uint8Array[] = [];
    for await (const chunk of zip.body as unknown as AsyncIterable<Uint8Array>) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    expect(bytes.length).toBe(zip.bytes);
    const dir = await mkdtemp(join(tmpdir(), 'rende-frames-zip-'));
    try {
      await writeFile(join(dir, 'frames.zip'), bytes);
      expect((await readZipEntries(join(dir, 'frames.zip'))).map((entry) => [entry.name, entry.size])).toEqual([
        ['AOV/shot_AOV_Cryptomatte0001.exr', 901],
        ['shot0001.png', 101],
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    expect((await getJobDetail({ ...userCtx(db, ana, at(12)), storage }, { number: job.number }))?.download).toEqual({ files: 2, size: '1002 B' });
    expect((await getJobDetail({ ...userCtx(db, bia, at(12)), storage }, { number: job.number }))?.download).toEqual({ files: 2, size: '1002 B' });
  });
});

describe('Update agent', () => {
  it('the admin asks; the claim and the heartbeat tell the agent; the hello of the new agent clears it', async () => {
    const job = await makeJob(userCtx(db, ana, T0), { name: 'Busy', frames: '1-20', chunkSize: 10, submit: true });
    await skipProbes(db);
    const machine = await makeMachine(db, 'TOWER-UPDATE', { os: 'windows' });
    const task = await claimAs(machine, at(1));
    expect(await rejection(requestAgentUpdate(userCtx(db, ana, at(2)), { machineId: machine.id }))).toBeInstanceOf(ForbiddenError);
    expect(await requestAgentUpdate(userCtx(db, admin, at(2)), { machineId: machine.id })).toEqual({ id: machine.id, requestedAt: at(2) });

    // O sinal de vida da tarefa que roda avisa; o `claim` não dá nada novo e avisa também.
    expect(await heartbeat(machineCtx(db, machine, at(3)), { taskId: task.id, framesDone: 0 })).toMatchObject({ stop: false, update: true });
    expect(await claim(machineCtx(db, machine, at(4)), { lane: 0 })).toEqual({ task: null, update: true });
    expect((await listMachines(userCtx(db, admin, at(4)))).rows.find((row) => row.id === machine.id)?.update).toMatchObject({ pending: true });
    expect((await listMachines(userCtx(db, ana, at(4)))).rows.find((row) => row.id === machine.id)?.update).toBeNull();
    expect(job.number).toBeGreaterThan(0);

    await hello(machineCtx(db, machine, at(5)), { os: 'windows', hostname: 'tower-01', agentVersion: '9.9.9', c4dVersion: '2026.4', gpuCount: 2, gpuNames: ['RTX 4090', 'RTX 4090'], renderLanes: 2 });
    expect((await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).updateRequestedAt).toBeNull();
    expect(await claim(machineCtx(db, machine, at(6)), { lane: 0 })).toMatchObject({ update: false });
  });

  it('a Mac runs the agent by hand: the admin is told to update it there', async () => {
    const mac = await makeMachine(db, 'BLUE-MAC', { os: 'macos' });
    const error = await rejection(requestAgentUpdate(userCtx(db, admin, at(1)), { machineId: mac.id }));
    expect(error).toBeInstanceOf(ConflictError);
    expect(error).toMatchObject({ reason: 'CANNOT_SELF_UPDATE' });
  });
});
