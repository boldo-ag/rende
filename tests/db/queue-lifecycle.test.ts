/**
 * A VIDA DE UMA TAREFA no banco de verdade: o aluguel vencido, a máquina que reinicia, o agente que
 * para e devolve a tarefa (`release`), falhar três vezes, cancelar (e o `stop` no sinal de vida),
 * pausar, o probe criando as tarefas, uma rodada inteira até DONE e a máquina que mexe no que não é
 * dela (`npm run test:db`).
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { claim, complete, fail, heartbeat, hello, release } from '@/lib/agent/api';
import type { ClaimedTask } from '@/lib/agent/protocol';
import { DEFAULT_TIMING } from '@/lib/agent/timing';
import { ConflictError, ForbiddenError, ValidationError } from '@/lib/errors';
import { runJobAction, setJobPriority } from '@/lib/jobs/commands';
import { reclaimLostTasks } from '@/lib/jobs/queue';

import { at, machineCtx, makeJob, makeMachine, makeUser, openDb, probeJson, resetDb, skipProbes, systemCtx, T0, userCtx, type TestMachine, type UserActor } from './support';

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

async function claimAs(machine: TestMachine, now: Date): Promise<ClaimedTask> {
  const task = (await claim(machineCtx(db, machine, now), {})).task;
  if (task === null) throw new Error(`${machine.name} got no task`);
  return task;
}

const jobRow = (id: string) => db.job.findUniqueOrThrow({ where: { id } });
const taskRow = (id: string) => db.task.findUniqueOrThrow({ where: { id } });
const eventKinds = async (jobId: string): Promise<string[]> => (await db.jobEvent.findMany({ where: { jobId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })).map((event) => event.kind);

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

describe('hello', () => {
  it('records what the machine is and answers with its name and the times', async () => {
    const machine = await makeMachine(db, 'HELLO', { os: null });
    const reply = await hello(machineCtx(db, machine, at(1), { ...DEFAULT_TIMING, leaseSeconds: 30 }), {
      os: 'windows',
      hostname: 'tower-01',
      agentVersion: '0.1.0',
      c4dVersion: '2026.4',
      gpuCount: 2,
      gpuNames: ['RTX 4090', 'RTX 4090'],
    });
    expect(reply).toEqual({ machine: { id: machine.id, name: 'HELLO', enabled: true }, heartbeatSeconds: 15, pollSeconds: 5, leaseSeconds: 30, probeSlot: true, liveFrames: true, renderLanes: 1, maintenance: true, recipes: true, recipeTests: true, recipeSync: true });
    expect(await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).toMatchObject({ os: 'windows', gpuCount: 2, c4dVersion: '2026.4', lastSeenAt: at(1) });
  });
});

describe('the lease', () => {
  it('sends the task of a machine that stopped answering back to the queue as LOST, not as a failure', async () => {
    const job = await makeJob(userCtx(db, admin), { frames: '1-10', submit: true });
    await skipProbes(db);
    const gone = await makeMachine(db, 'GONE');
    const task = await claimAs(gone, T0);

    expect(await reclaimLostTasks(systemCtx(db, at(180)))).toBe(0);
    expect(await reclaimLostTasks(systemCtx(db, at(181)))).toBe(1);
    expect(await taskRow(task.id)).toMatchObject({ status: 'QUEUED', machineId: null, leaseUntil: null, failures: 0, attempts: 1, framesDone: 0 });
    expect(await db.taskAttempt.findMany({ where: { taskId: task.id } })).toMatchObject([{ outcome: 'LOST', finishedAt: at(181) }]);
    expect(await eventKinds(job.id)).toContain('task.lost');

    // A máquina volta e manda sinal de vida: a tarefa não é mais dela.
    expect(await heartbeat(machineCtx(db, gone, at(190)), { taskId: task.id, framesDone: 5 })).toEqual({ stop: true, reason: 'not-held' });
    const again = await claimAs(await makeMachine(db, 'NEXT'), at(200));
    expect(again.id).toBe(task.id);
    expect(again.attempt).toBe(2);
  });

  it('is renewed by every heartbeat, which also records the progress', async () => {
    const job = await makeJob(userCtx(db, admin), { frames: '1-10', submit: true });
    await skipProbes(db);
    const machine = await makeMachine(db, 'ALIVE');
    const task = await claimAs(machine, T0);

    expect(await heartbeat(machineCtx(db, machine, at(100)), { taskId: task.id, framesDone: 4 })).toEqual({ stop: false, leaseSeconds: 180, yield: false, update: false });
    expect(await reclaimLostTasks(systemCtx(db, at(200)))).toBe(0);
    expect((await taskRow(task.id)).leaseUntil).toEqual(at(280));
    expect((await jobRow(job.id)).framesDone).toBe(4);
    // Mais frames do que a tarefa tem não passa do total dela.
    await heartbeat(machineCtx(db, machine, at(110)), { taskId: task.id, framesDone: 99 });
    expect((await taskRow(task.id)).framesDone).toBe(10);
  });

  it('follows the shortened lease of a test (RENDE_LEASE_SECONDS)', async () => {
    await makeJob(userCtx(db, admin), { frames: '1-10', submit: true });
    await skipProbes(db);
    const machine = await makeMachine(db, 'SHORT');
    const task = (await claim(machineCtx(db, machine, T0, { ...DEFAULT_TIMING, leaseSeconds: 30 }), {})).task;
    expect((await taskRow(task?.id ?? '')).leaseUntil).toEqual(at(30));
    expect(await reclaimLostTasks(systemCtx(db, at(31)))).toBe(1);
  });

  it('takes back the task of a machine that asks for another one (the agent restarted)', async () => {
    await makeJob(userCtx(db, admin), { frames: '1-20', submit: true });
    await skipProbes(db);
    const machine = await makeMachine(db, 'RESTARTED');
    const first = await claimAs(machine, T0);
    const second = await claimAs(machine, at(10));

    const attempts = await db.taskAttempt.findMany({ where: { taskId: first.id }, orderBy: { startedAt: 'asc' } });
    expect(attempts.map((attempt) => attempt.outcome)).toEqual(['LOST', 'RUNNING']);
    expect(second.id).toBe(first.id);
    expect(second.attempt).toBe(2);
    expect(await db.task.count({ where: { machineId: machine.id, status: 'RUNNING' } })).toBe(1);
    expect((await taskRow(first.id)).failures).toBe(0);
  });
});

describe('release (the agent is stopping)', () => {
  it('sends the task back to the queue as LOST right away, without counting a failure', async () => {
    const job = await makeJob(userCtx(db, admin), { frames: '1-20', submit: true });
    await skipProbes(db);
    const machine = await makeMachine(db, 'STOPPING');
    const task = await claimAs(machine, T0);
    await heartbeat(machineCtx(db, machine, at(15)), { taskId: task.id, framesDone: 3 });

    expect(await release(machineCtx(db, machine, at(20)), task.id, {})).toEqual({ ok: true });
    expect(await taskRow(task.id)).toMatchObject({ status: 'QUEUED', machineId: null, leaseUntil: null, failures: 0, attempts: 1, framesDone: 0 });
    expect(await db.taskAttempt.findMany({ where: { taskId: task.id } })).toMatchObject([{ outcome: 'LOST', finishedAt: at(20) }]);
    expect(await jobRow(job.id)).toMatchObject({ status: 'RENDERING', framesDone: 0, tasksFailed: 0 });
    const lost = await db.jobEvent.findFirstOrThrow({ where: { jobId: job.id, kind: 'task.lost' } });
    expect(lost.message).toBe('Frames 1-10 went back to the queue: STOPPING stopped its agent.');

    // Devolvida uma vez, ela não é mais da máquina: devolver de novo é 409.
    expect(await rejection(release(machineCtx(db, machine, at(21)), task.id, {}))).toMatchObject({ status: 409, reason: 'TASK_NOT_HELD' });
    // E volta a sair da fila, para quem pedir (a mesma máquina, quando o agente volta).
    const again = await claimAs(machine, at(30));
    expect(again).toMatchObject({ id: task.id, attempt: 2 });
  });

  it('the scene that does not fit the disk (0.12.0): back to the queue without a failure, the timeline says how much was missing, and the machine can skip the job', async () => {
    const big = await makeJob(userCtx(db, admin), { frames: '1-10', submit: true });
    const small = await makeJob(userCtx(db, admin), { frames: '1-10', submit: true });
    await skipProbes(db);
    const machine = await makeMachine(db, 'TOWER-CHEIA');
    const task = await claimAs(machine, T0);
    expect(task.job.id).toBe(big.id);

    expect(await release(machineCtx(db, machine, at(5)), task.id, { reason: 'no-space', detail: 'needs 28.4 GB, 8.1 GB free' })).toEqual({ ok: true });
    expect(await taskRow(task.id)).toMatchObject({ status: 'QUEUED', machineId: null, failures: 0 });
    const lost = await db.jobEvent.findFirstOrThrow({ where: { jobId: big.id, kind: 'task.lost' } });
    expect(lost.message).toBe('Frames 1-10 went back to the queue: TOWER-CHEIA has no disk space for this scene (needs 28.4 GB, 8.1 GB free).');

    // Pulando o job grande, a máquina pega o pequeno; pulando os dois, nada.
    const next = (await claim(machineCtx(db, machine, at(6)), { skipJobs: [big.id] })).task;
    expect(next?.job.id).toBe(small.id);
    const other = await makeMachine(db, 'TOWER-VAZIA');
    expect((await claim(machineCtx(db, other, at(7)), { skipJobs: [big.id, small.id] })).task).toBeNull();
    // Sem pular, a outra máquina pega o job grande.
    expect((await claim(machineCtx(db, other, at(8)), {})).task?.job.id).toBe(big.id);
  });

  it('refuses a task the machine does not hold (another machine, or canceled), and changes nothing', async () => {
    const job = await makeJob(userCtx(db, ana), { frames: '1-10', submit: true });
    await skipProbes(db);
    const owner = await makeMachine(db, 'OWNER');
    const intruder = await makeMachine(db, 'INTRUDER');
    const task = await claimAs(owner, at(1));

    expect(await rejection(release(machineCtx(db, intruder, at(2)), task.id, {}))).toMatchObject({ status: 409, reason: 'TASK_NOT_HELD' });
    expect(await taskRow(task.id)).toMatchObject({ status: 'RUNNING', machineId: owner.id });

    await runJobAction(userCtx(db, ana, at(3)), { number: job.number, action: 'cancel' });
    expect(await rejection(release(machineCtx(db, owner, at(4)), task.id, {}))).toMatchObject({ status: 409, reason: 'TASK_NOT_HELD' });
    expect(await taskRow(task.id)).toMatchObject({ status: 'CANCELED' });
  });
});

describe('failing', () => {
  it('makes a task FAILED on the third real failure; the job goes on, settles FAILED, and "Retry failed" brings it back', async () => {
    const job = await makeJob(userCtx(db, admin), { frames: '1-20', submit: true });
    await skipProbes(db);
    // Três máquinas, uma falha cada: a que falhou a tarefa a deixa para o fim da fila dela.
    const flaky = [await makeMachine(db, 'FLAKY-A'), await makeMachine(db, 'FLAKY-B'), await makeMachine(db, 'FLAKY-C')];

    let doomed = '';
    for (let n = 1; n <= 3; n += 1) {
      const machine = flaky[n - 1]!;
      const task = await claimAs(machine, at(n * 10));
      doomed ||= task.id;
      expect(task.id).toBe(doomed);
      const reply = await fail(machineCtx(db, machine, at(n * 10 + 1)), task.id, { error: `Redshift crashed (${n})\nmore lines`, logTail: 'x'.repeat(10_000), framesDone: 2 });
      expect(reply).toEqual({ ok: true, final: n === 3 });
      if (n < 3) expect(await taskRow(doomed)).toMatchObject({ status: 'QUEUED', failures: n, machineId: null });
    }
    expect(await taskRow(doomed)).toMatchObject({ status: 'FAILED', failures: 3, attempts: 3, machineId: null, lastError: 'Redshift crashed (3)\nmore lines' });
    const lastAttempt = await db.taskAttempt.findFirstOrThrow({ where: { taskId: doomed }, orderBy: { startedAt: 'desc' } });
    expect(lastAttempt).toMatchObject({ outcome: 'FAILED', framesDone: 2 });
    expect(lastAttempt.logTail).toHaveLength(8192);

    // O job segue com a outra tarefa e assenta FAILED quando ela termina.
    const first = flaky[0]!;
    const other = await claimAs(first, at(40));
    expect(other.id).not.toBe(doomed);
    expect((await jobRow(job.id)).status).toBe('RENDERING');
    await complete(machineCtx(db, first, at(50)), other.id, { framesDone: 10, renderSeconds: 100, files: [] });
    expect(await jobRow(job.id)).toMatchObject({ status: 'FAILED', tasksDone: 1, tasksFailed: 1, tasksTotal: 2, framesDone: 10, finishedAt: at(50) });
    expect(await eventKinds(job.id)).toEqual(expect.arrayContaining(['task.failed', 'job.failed']));

    expect(await runJobAction(userCtx(db, admin, at(60)), { number: job.number, action: 'retry' })).toEqual({ number: job.number, status: 'QUEUED' });
    expect(await taskRow(doomed)).toMatchObject({ status: 'QUEUED', failures: 0 });
    expect((await jobRow(job.id)).finishedAt).toBeNull();
    // Só sobrou ela: a máquina que já a falhou pega de novo (o fim da fila não é exclusão).
    const retried = await claimAs(first, at(61));
    expect(retried.id).toBe(doomed);
    expect((await jobRow(job.id)).status).toBe('RENDERING');
    await complete(machineCtx(db, first, at(70)), retried.id, { framesDone: 10, renderSeconds: 100, files: [] });
    expect(await jobRow(job.id)).toMatchObject({ status: 'DONE', tasksDone: 2, tasksFailed: 0, framesDone: 20, finishedAt: at(70) });
  });

  it('fails the job when the probe fails three times ("Couldn\'t read the scene")', async () => {
    const job = await makeJob(userCtx(db, admin), { submit: true });
    const machine = await makeMachine(db, 'PROBER');
    for (let n = 1; n <= 3; n += 1) {
      const task = await claimAs(machine, at(n));
      expect(task.kind).toBe('PROBE');
      await fail(machineCtx(db, machine, at(n)), task.id, { error: 'c4dpy: the scene could not be opened' });
    }
    expect(await jobRow(job.id)).toMatchObject({ status: 'FAILED', tasksTotal: 0, finishedAt: at(3) });
    const failed = await db.jobEvent.findFirstOrThrow({ where: { jobId: job.id, kind: 'job.failed' } });
    expect(failed.message).toBe("Couldn't read the scene.");
    expect((await claim(machineCtx(db, machine, at(4)), {})).task).toBeNull();
  });
});

describe('a task the machine already failed goes last for that machine', () => {
  it('sends the machine to the next task, and the failed one to another machine', async () => {
    const job = await makeJob(userCtx(db, admin), { name: 'X', frames: '1-20', submit: true });
    await skipProbes(db);
    const a = await makeMachine(db, 'A');
    const b = await makeMachine(db, 'B');
    const first = await claimAs(a, at(1));
    expect(first.index).toBe(1);
    await fail(machineCtx(db, a, at(2)), first.id, { error: 'Redshift crashed' });

    const next = await claimAs(a, at(3));
    expect(next).toMatchObject({ index: 2, job: { number: job.number } });
    const other = await claimAs(b, at(4));
    expect(other.id).toBe(first.id);
    expect(other.attempt).toBe(2);
  });

  it('still hands it back when nothing else is eligible (a preference, not an exclusion)', async () => {
    await makeJob(userCtx(db, admin), { name: 'Only', frames: '1-10', submit: true });
    await skipProbes(db);
    const a = await makeMachine(db, 'A');
    const task = await claimAs(a, at(1));
    await fail(machineCtx(db, a, at(2)), task.id, { error: 'Redshift crashed' });

    const again = await claimAs(a, at(3));
    expect(again.id).toBe(task.id);
    expect(again.attempt).toBe(2);
  });

  it('comes after the priority: a failed task of a more urgent job still wins', async () => {
    const urgent = await makeJob(userCtx(db, admin, T0), { name: 'Urgent', frames: '1-10', priority: 90, submit: true });
    await makeJob(userCtx(db, admin, at(1)), { name: 'Normal', frames: '1-10', priority: 50, submit: true });
    await skipProbes(db);
    const a = await makeMachine(db, 'A');
    const task = await claimAs(a, at(2));
    expect(task.job.number).toBe(urgent.number);
    await fail(machineCtx(db, a, at(3)), task.id, { error: 'Redshift crashed' });

    expect((await claimAs(a, at(4))).id).toBe(task.id);
  });
});

describe('cancel', () => {
  it('cancels the queue, tells the running machine to stop on its next heartbeat, and refuses its late result', async () => {
    const job = await makeJob(userCtx(db, ana), { frames: '1-30', submit: true });
    await skipProbes(db);
    const busy = await makeMachine(db, 'BUSY');
    const task = await claimAs(busy, at(1));
    expect(await heartbeat(machineCtx(db, busy, at(5)), { taskId: task.id, framesDone: 2 })).toEqual({ stop: false, leaseSeconds: 180, yield: false, update: false });

    expect(await rejection(runJobAction(userCtx(db, bia, at(6)), { number: job.number, action: 'cancel' }))).toBeInstanceOf(ForbiddenError);
    expect(await runJobAction(userCtx(db, ana, at(7)), { number: job.number, action: 'cancel' })).toEqual({ number: job.number, status: 'CANCELED' });

    expect(await heartbeat(machineCtx(db, busy, at(10)), { taskId: task.id, framesDone: 3 })).toEqual({ stop: true, reason: 'canceled' });
    const late = await rejection(complete(machineCtx(db, busy, at(11)), task.id, { framesDone: 10, renderSeconds: 1, files: [] }));
    expect(late).toBeInstanceOf(ConflictError);
    expect(late).toMatchObject({ status: 409, reason: 'TASK_NOT_HELD' });

    expect(await db.task.groupBy({ by: ['status'], where: { jobId: job.id, kind: 'RENDER' }, _count: true })).toEqual([{ status: 'CANCELED', _count: 3 }]);
    expect(await db.taskAttempt.findFirstOrThrow({ where: { taskId: task.id } })).toMatchObject({ outcome: 'CANCELED', finishedAt: at(7) });
    expect(await jobRow(job.id)).toMatchObject({ status: 'CANCELED', framesDone: 0, finishedAt: at(7) });
    expect((await claim(machineCtx(db, busy, at(12)), {})).task).toBeNull();
    expect(await rejection(runJobAction(userCtx(db, ana, at(13)), { number: job.number, action: 'cancel' }))).toMatchObject({ reason: 'JOB_FINISHED' });
  });
});

describe('pause, resume and priority', () => {
  it('stops handing out new tasks while the running one finishes; resume brings the rest back', async () => {
    const job = await makeJob(userCtx(db, ana), { frames: '1-30', submit: true });
    await skipProbes(db);
    const first = await makeMachine(db, 'FIRST');
    const second = await makeMachine(db, 'SECOND');
    const running = await claimAs(first, at(1));

    expect(await runJobAction(userCtx(db, ana, at(2)), { number: job.number, action: 'pause' })).toEqual({ number: job.number, status: 'PAUSED' });
    expect((await claim(machineCtx(db, second, at(3)), {})).task).toBeNull();
    await complete(machineCtx(db, first, at(4)), running.id, { framesDone: 10, renderSeconds: 30, files: [] });
    expect(await jobRow(job.id)).toMatchObject({ status: 'PAUSED', tasksDone: 1 });

    expect(await runJobAction(userCtx(db, admin, at(5)), { number: job.number, action: 'resume' })).toEqual({ number: job.number, status: 'RENDERING' });
    expect((await claimAs(second, at(6))).index).toBe(2);
  });

  it('keeps the urgent range (76 to 100) for admins', async () => {
    const job = await makeJob(userCtx(db, ana), { frames: '1-10', priority: 60 });
    expect(await rejection(setJobPriority(userCtx(db, ana, at(1)), { number: job.number, priority: 80 }))).toBeInstanceOf(ForbiddenError);
    expect(await setJobPriority(userCtx(db, ana, at(2)), { number: job.number, priority: 70 })).toMatchObject({ priority: 70 });
    expect(await setJobPriority(userCtx(db, admin, at(3)), { number: job.number, priority: 90 })).toMatchObject({ priority: 90 });
    const events = await db.jobEvent.findMany({ where: { jobId: job.id, kind: 'job.priority' }, orderBy: { createdAt: 'asc' } });
    expect(events.map((event) => event.message)).toEqual(['Priority changed from 60 to 70.', 'Priority changed from 70 to 90.']);
    expect(await rejection(setJobPriority(userCtx(db, bia, at(4)), { number: job.number, priority: 10 }))).toBeInstanceOf(ForbiddenError);
  });
});

describe('the probe', () => {
  it('creates the render tasks of a job sent before the scene was read, in the same transaction', async () => {
    const job = await makeJob(userCtx(db, admin), { submit: true, chunkSize: 10 });
    expect(await jobRow(job.id)).toMatchObject({ status: 'QUEUED', framesFromScene: true, frameList: null, tasksTotal: 0 });
    const machine = await makeMachine(db, 'PROBER');
    const probe = await claimAs(machine, at(1));
    expect(probe).toMatchObject({ kind: 'PROBE', index: 0, frames: null });

    await complete(machineCtx(db, machine, at(20)), probe.id, { framesDone: 0, renderSeconds: 15, files: [], probe: probeJson(120, 360) });
    const row = await jobRow(job.id);
    expect(row).toMatchObject({ status: 'QUEUED', frameList: '120-360', frameCount: 241, tasksTotal: 25, probeAt: at(20) });
    expect(row.probe).toMatchObject({ ok: true, render: { largura: 1920 } });
    const tasks = await db.task.findMany({ where: { jobId: job.id, kind: 'RENDER' }, orderBy: { index: 'asc' } });
    expect(tasks).toHaveLength(25);
    expect(tasks[0]).toMatchObject({ index: 1, frameStart: 120, frameEnd: 129, frameCount: 10, status: 'QUEUED' });
    expect(tasks[24]).toMatchObject({ index: 25, frameStart: 360, frameEnd: 360, frameCount: 1 });
    const done = await db.jobEvent.findFirstOrThrow({ where: { jobId: job.id, kind: 'probe.done' } });
    expect(done.message).toBe('Read the scene: 1920 × 1080, frames 120-360 · 241 frames, 1 missing texture. 25 tasks queued.');
    expect((await claimAs(machine, at(21))).frames).toEqual({ start: 120, end: 129, step: 1, count: 10 });
  });

  it('lets a draft read the scene, and creates the tasks only when it is sent', async () => {
    const job = await makeJob(userCtx(db, ana), { name: 'Draft' });
    const machine = await makeMachine(db, 'PROBER');
    const probe = await claimAs(machine, at(1));
    await complete(machineCtx(db, machine, at(2)), probe.id, { framesDone: 0, renderSeconds: 12, files: [], probe: probeJson(1, 45) });
    expect(await jobRow(job.id)).toMatchObject({ status: 'DRAFT', frameList: '1-45', frameCount: 45, tasksTotal: 0 });

    expect(await runJobAction(userCtx(db, ana, at(3)), { number: job.number, action: 'submit' })).toEqual({ number: job.number, status: 'QUEUED' });
    expect(await jobRow(job.id)).toMatchObject({ status: 'QUEUED', tasksTotal: 5, submittedAt: at(3) });
  });

  it('refuses a probe it cannot use (no result, or a take that is not there), and changes nothing', async () => {
    const job = await makeJob(userCtx(db, admin), { submit: true, take: 'Wide' });
    const machine = await makeMachine(db, 'PROBER');
    const probe = await claimAs(machine, at(1));

    expect(await rejection(complete(machineCtx(db, machine, at(2)), probe.id, { framesDone: 0, renderSeconds: 1, files: [] }))).toBeInstanceOf(ValidationError);
    const wrongTake = await rejection(complete(machineCtx(db, machine, at(3)), probe.id, { framesDone: 0, renderSeconds: 1, files: [], probe: probeJson(1, 10, 1, 'Main') }));
    expect(wrongTake).toBeInstanceOf(ValidationError);
    expect((wrongTake as ValidationError).message).toBe('The take "Wide" is not in the scene.');
    expect(await taskRow(probe.id)).toMatchObject({ status: 'RUNNING', machineId: machine.id });
    expect(await jobRow(job.id)).toMatchObject({ frameList: null, probe: null, tasksTotal: 0 });
  });
});

describe('a full run', () => {
  it('counts the frames as they come, settles DONE, and keeps one output per name', async () => {
    const job = await makeJob(userCtx(db, admin), { frames: '1-30', submit: true });
    await skipProbes(db);
    const a = await makeMachine(db, 'A');
    const b = await makeMachine(db, 'B');
    const ta = await claimAs(a, at(1));
    const tb = await claimAs(b, at(1));
    expect(await jobRow(job.id)).toMatchObject({ status: 'RENDERING', startedAt: at(1) });

    await heartbeat(machineCtx(db, a, at(15)), { taskId: ta.id, framesDone: 4 });
    await heartbeat(machineCtx(db, b, at(15)), { taskId: tb.id, framesDone: 6 });
    expect((await jobRow(job.id)).framesDone).toBe(10);

    const files = (task: ClaimedTask) => [
      ...Array.from({ length: 10 }, (_, i) => ({ name: `frames/shot_${String((task.frames?.start ?? 0) + i).padStart(4, '0')}.png`, bytes: 1000 + i, frame: (task.frames?.start ?? 0) + i })),
      { name: 'aov\\cryptomatte.exr', bytes: 5, frame: null },
    ];
    await complete(machineCtx(db, a, at(30)), ta.id, { framesDone: 10, renderSeconds: 29, files: files(ta) });
    expect(await jobRow(job.id)).toMatchObject({ framesDone: 16, tasksDone: 1, status: 'RENDERING' });
    await complete(machineCtx(db, b, at(31)), tb.id, { framesDone: 10, renderSeconds: 30, files: files(tb) });
    const tc = await claimAs(a, at(32));
    await complete(machineCtx(db, a, at(60)), tc.id, { framesDone: 10, renderSeconds: 28, files: files(tc) });

    expect(await jobRow(job.id)).toMatchObject({ status: 'DONE', framesDone: 30, tasksDone: 3, tasksTotal: 3, finishedAt: at(60) });
    expect(await db.outputFile.count({ where: { jobId: job.id } })).toBe(31);
    // O mesmo arquivo (o AOV com arquivo próprio) mandado por três tarefas: fica o último.
    expect(await db.outputFile.findFirstOrThrow({ where: { jobId: job.id, name: 'aov/cryptomatte.exr' } })).toMatchObject({ taskId: tc.id, frame: null });
    expect(await db.taskAttempt.findFirstOrThrow({ where: { taskId: ta.id } })).toMatchObject({ outcome: 'DONE', renderSeconds: 29, framesDone: 10 });
    expect(await eventKinds(job.id)).toEqual(['job.created', 'job.submitted', 'job.started', 'job.done']);
    expect(await db.machine.findUniqueOrThrow({ where: { id: a.id }, select: { lastSeenAt: true, lastJobId: true } })).toEqual({ lastSeenAt: at(60), lastJobId: job.id });
  });
});

describe('a machine only touches the task it holds', () => {
  it('answers 409 to another machine, and nothing changes', async () => {
    await makeJob(userCtx(db, admin), { frames: '1-10', submit: true });
    await skipProbes(db);
    const owner = await makeMachine(db, 'OWNER');
    const intruder = await makeMachine(db, 'INTRUDER');
    const task = await claimAs(owner, at(1));

    expect(await rejection(complete(machineCtx(db, intruder, at(2)), task.id, { framesDone: 10, renderSeconds: 1, files: [] }))).toMatchObject({ status: 409, reason: 'TASK_NOT_HELD' });
    expect(await rejection(fail(machineCtx(db, intruder, at(2)), task.id, { error: 'nope' }))).toMatchObject({ status: 409, reason: 'TASK_NOT_HELD' });
    expect(await heartbeat(machineCtx(db, intruder, at(2)), { taskId: task.id, framesDone: 1 })).toEqual({ stop: true, reason: 'not-held' });
    expect(await rejection(complete(machineCtx(db, owner, at(2)), 'no-such-task', { framesDone: 1, renderSeconds: 1, files: [] }))).toMatchObject({ status: 409 });
    expect(await taskRow(task.id)).toMatchObject({ status: 'RUNNING', machineId: owner.id, attempts: 1, failures: 0, framesDone: 0 });
  });
});
