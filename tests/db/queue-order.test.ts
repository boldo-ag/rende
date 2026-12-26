/**
 * A ORDEM DA FILA e a disputa: quem sai primeiro, quem pode sair, e duas máquinas pedindo ao mesmo
 * tempo — contra o Postgres de verdade (`npm run test:db`).
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { claim, complete } from '@/lib/agent/api';
import type { ClaimedTask } from '@/lib/agent/protocol';
import { runJobAction } from '@/lib/jobs/commands';

import { at, machineCtx, makeJob, makeMachine, makeUser, openDb, probeJson, resetDb, skipProbes, T0, userCtx, type TestMachine, type UserActor } from './support';

const db = openDb();
let admin: UserActor;

beforeEach(async () => {
  await resetDb(db);
  admin = await makeUser(db, 'admin@example.com', 'ADMIN');
});

afterAll(async () => {
  await db.$disconnect();
});

async function claimAs(machine: TestMachine, now: Date): Promise<ClaimedTask | null> {
  return (await claim(machineCtx(db, machine, now), {})).task;
}

async function finish(machine: TestMachine, task: ClaimedTask, now: Date): Promise<void> {
  await complete(machineCtx(db, machine, now), task.id, {
    framesDone: task.frames?.count ?? 0,
    renderSeconds: 1,
    files: [],
    ...(task.kind === 'PROBE' ? { probe: probeJson(1, 20) } : {}),
  });
}

const label = (task: ClaimedTask | null): string => (task === null ? 'none' : `${task.job.name}:${task.kind}:${task.index}`);

describe('the order the queue hands out tasks', () => {
  it('gives the probes first, then the higher priority, then the frame order', async () => {
    await makeJob(userCtx(db, admin, T0), { name: 'A', frames: '1-20', priority: 50, submit: true });
    await makeJob(userCtx(db, admin, at(1)), { name: 'B', frames: '1-20', priority: 80, submit: true });
    const machine = await makeMachine(db, 'M1');

    const order: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      const task = await claimAs(machine, at(10 + i));
      order.push(label(task));
      if (task !== null) await finish(machine, task, at(10 + i));
    }
    expect(order).toEqual(['B:PROBE:0', 'A:PROBE:0', 'B:RENDER:1', 'B:RENDER:2', 'A:RENDER:1', 'A:RENDER:2']);
    expect(await claimAs(machine, at(20))).toBeNull();
  });

  it('breaks a priority tie with the job the machine did last (its cache), before who was sent first', async () => {
    await makeJob(userCtx(db, admin, T0), { name: 'X', frames: '1-10', submit: true });
    const y = await makeJob(userCtx(db, admin, at(1)), { name: 'Y', frames: '1-10', submit: true });
    await skipProbes(db);
    const warm = await makeMachine(db, 'WARM', { lastJobId: y.id });
    const cold = await makeMachine(db, 'COLD');

    expect(label(await claimAs(warm, at(5)))).toBe('Y:RENDER:1');
    expect(label(await claimAs(cold, at(5)))).toBe('X:RENDER:1');
  });

  it('then the deadline (earlier first, none last), then who was sent first, then the frames', async () => {
    await makeJob(userCtx(db, admin, T0), { name: 'Early', frames: '1-20', submit: true });
    await makeJob(userCtx(db, admin, at(1)), { name: 'Late', frames: '1-10', submit: true, deadline: '2026-10-20T12:00:00Z' });
    await makeJob(userCtx(db, admin, at(2)), { name: 'Soon', frames: '1-10', submit: true, deadline: '2026-10-14T12:00:00Z' });
    await makeJob(userCtx(db, admin, at(3)), { name: 'Later', frames: '1-10', submit: true });
    await skipProbes(db);

    const order: string[] = [];
    for (let i = 0; i < 6; i += 1) order.push(label(await claimAs(await makeMachine(db, `FRESH-${i}`), at(10))));
    expect(order).toEqual(['Soon:RENDER:1', 'Late:RENDER:1', 'Early:RENDER:1', 'Early:RENDER:2', 'Later:RENDER:1', 'none']);
  });

  it('hands out the probe of a draft but not a paused job, keeps an OS to its machines, and skips disabled machines', async () => {
    await makeJob(userCtx(db, admin, T0), { name: 'Draft', frames: '1-10' });
    const paused = await makeJob(userCtx(db, admin, at(1)), { name: 'Paused', frames: '1-10', submit: true });
    await runJobAction(userCtx(db, admin, at(2)), { number: paused.number, action: 'pause' });
    await makeJob(userCtx(db, admin, at(3)), { name: 'Windows', frames: '1-10', submit: true, requiresOs: 'windows' });
    const linux = await makeMachine(db, 'LINUX', { os: 'linux' });
    const windows = await makeMachine(db, 'WIN', { os: 'windows' });
    const off = await makeMachine(db, 'OFF', { os: 'windows', enabled: false });

    const draftProbe = await claimAs(linux, at(5));
    expect(label(draftProbe)).toBe('Draft:PROBE:0');
    if (draftProbe !== null) await finish(linux, draftProbe, at(6));
    // O rascunho não tem tarefa de render; o pausado não entrega nada; o de Windows não é do Linux.
    expect(await claimAs(linux, at(7))).toBeNull();
    expect(await claimAs(off, at(7))).toBeNull();
    expect(label(await claimAs(windows, at(8)))).toBe('Windows:PROBE:0');
  });
});

describe('two machines asking at the same time', () => {
  it('never get the same task', async () => {
    const job = await makeJob(userCtx(db, admin, T0), { frames: '1-100', chunkSize: 10, submit: true });
    // Um segundo cliente: outro pool de conexões, como um segundo processo do servidor.
    const other = openDb();
    try {
      const machines = await Promise.all(Array.from({ length: 16 }, (_, i) => makeMachine(db, `RACE-${i}`)));
      const replies = await Promise.all(machines.map((machine, i) => claim(machineCtx(i % 2 === 0 ? db : other, machine, at(1)), {})));
      const tasks = replies.map((reply) => reply.task).filter((task): task is ClaimedTask => task !== null);

      expect(tasks).toHaveLength(11); // o probe e as 10 de render
      expect(new Set(tasks.map((task) => task.id)).size).toBe(11);
      const running = await db.task.findMany({ where: { status: 'RUNNING' }, select: { machineId: true, attempts: true } });
      expect(running).toHaveLength(11);
      expect(new Set(running.map((row) => row.machineId)).size).toBe(11);
      expect(running.every((row) => row.attempts === 1)).toBe(true);
      expect(await db.taskAttempt.count()).toBe(11);
      expect(await db.job.findUniqueOrThrow({ where: { id: job.id }, select: { status: true, tasksTotal: true } })).toEqual({ status: 'RENDERING', tasksTotal: 10 });
    } finally {
      await other.$disconnect();
    }
  });
});
