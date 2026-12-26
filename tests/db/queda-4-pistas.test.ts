/**
 * A QUEDA COM 4 PISTAS (0.8.1, 13/10/2026) no banco de verdade (`npm run test:db`):
 *
 *   - a conexão que voltava para o pool no meio de uma transação (o bug do Prisma 7.8 com o
 *     `@prisma/adapter-pg`, quando a transação desiste de esperar conexão) — e a trava do
 *     `src/lib/db/adapter.ts`;
 *   - o pool e as travas com tempo máximo: ninguém espera para sempre;
 *   - o sinal de vida que não espera a linha do job, e as quatro pistas de um job registrando frames,
 *     mandando sinal de vida e terminando ao mesmo tempo, com as contas exatas;
 *   - o silêncio geral: o worker não vence aluguel quando nenhuma máquina é ouvida, e vence o da
 *     máquina que sumiu enquanto as outras eram ouvidas.
 */
import { setTimeout as sleep } from 'node:timers/promises';

import { PrismaClient } from '@prisma/client';
import { afterAll, beforeEach, describe, expect, inject, it } from 'vitest';

import { claim, complete, frame, heartbeat, hello } from '@/lib/agent/api';
import type { ClaimedTask } from '@/lib/agent/protocol';
import { DEFAULT_TIMING } from '@/lib/agent/timing';
import { createAdapter } from '@/lib/db/adapter';
import { getJobDetail } from '@/lib/jobs/read';
import { lastAgentContact, reclaimExpiredLeases, reclaimLostTasks } from '@/lib/jobs/queue';
import { holdsLease, silenceAtStart, watchSilence, type SilenceWatch } from '@/lib/jobs/silence';

import { fakeStorage } from '../support/fake-storage';
import { at, machineCtx, makeJob, makeMachine, makeUser, openDb, resetDb, skipProbes, systemCtx, T0, userCtx, type TestMachine, type UserActor } from './support';

const db = openDb();
const url = inject('databaseUrl');
let admin: UserActor;
const extra: PrismaClient[] = [];

/** Um cliente com o adaptador do Rende (`createAdapter`), com o pool e os tempos do teste. */
function guardedClient(options: Parameters<typeof createAdapter>[1]): PrismaClient {
  const client = new PrismaClient({ adapter: createAdapter(url, options) });
  extra.push(client);
  return client;
}

beforeEach(async () => {
  await resetDb(db);
  admin = await makeUser(db, 'admin@example.com', 'ADMIN');
});

afterAll(async () => {
  await Promise.all(extra.map((client) => client.$disconnect()));
  await db.$disconnect();
});

/** Segura a linha `FOR UPDATE` noutra conexão por `ms` (quem segura: um engasgo qualquer). */
async function holdRow(table: 'Job' | 'Machine', id: string, ms: number): Promise<{ readonly released: Promise<void> }> {
  let locked!: () => void;
  const ready = new Promise<void>((resolve) => {
    locked = resolve;
  });
  const released = db.$transaction(
    async (tx) => {
      if (table === 'Job') await tx.$queryRaw`SELECT "id" FROM "Job" WHERE "id" = ${id} FOR UPDATE`;
      else await tx.$queryRaw`SELECT "id" FROM "Machine" WHERE "id" = ${id} FOR UPDATE`;
      locked();
      await sleep(ms);
    },
    { timeout: ms + 10_000 },
  );
  await ready;
  return { released: released.then(() => undefined) };
}

async function elapsed(work: Promise<unknown>): Promise<number> {
  const started = performance.now();
  await work;
  return performance.now() - started;
}

async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error('expected a rejection');
}

// ─────────────────────────────── O pool ───────────────────────────────

describe('the connection pool (src/lib/db/adapter.ts)', () => {
  it('a transaction that gave up waiting for a connection does not give it back to the pool inside a transaction', async () => {
    const machine = await makeMachine(db, 'POOL');
    const guarded = guardedClient({ max: 1, connectionTimeoutMillis: 60_000 });
    // A única conexão do pool, presa 1,5 s numa transação.
    const holder = guarded.$transaction(async (tx) => tx.$queryRaw`SELECT pg_sleep(1.5)::text AS slept`, { timeout: 10_000, maxWait: 5_000 });
    await sleep(100);
    const gaveUp = await rejection(guarded.$transaction(async (tx) => tx.$queryRaw`SELECT 1 AS one`, { maxWait: 300, timeout: 5_000 }));
    expect(gaveUp.message).toMatch(/Unable to start a transaction in the given time/u);
    await holder;
    // A conexão chega depois para quem desistiu: `BEGIN`, e de volta para o pool (antes, sem `ROLLBACK`).
    await sleep(300);
    // A escrita solta seguinte vale de verdade (antes, ficava presa na transação esquecida, sem gravar)…
    await guarded.machine.update({ where: { id: machine.id }, data: { hostname: 'after' } });
    expect((await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).hostname).toBe('after');
    // …e não segura a linha: outra sessão grava nela na hora.
    const other = db.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '1s'`;
      await tx.machine.update({ where: { id: machine.id }, data: { hostname: 'other' } });
    });
    expect(await elapsed(other)).toBeLessThan(1000);
  });

  it('nobody waits forever: a full pool fails in connectionTimeoutMillis, and a held row lock in lock_timeout', async () => {
    const machine = await makeMachine(db, 'WAITS');
    const pool = guardedClient({ max: 1, connectionTimeoutMillis: 300 });
    const holder = pool.$transaction(async (tx) => tx.$queryRaw`SELECT pg_sleep(1.5)::text AS slept`, { timeout: 10_000, maxWait: 5_000 });
    await sleep(100);
    const started = performance.now();
    expect((await rejection(pool.machine.findUnique({ where: { id: machine.id } }))).message).toMatch(/timeout/iu);
    expect(performance.now() - started).toBeLessThan(1000);
    await holder;

    const locks = guardedClient({ lockTimeoutMs: 300 });
    const { released } = await holdRow('Machine', machine.id, 1500);
    const waited = performance.now();
    expect((await rejection(locks.machine.update({ where: { id: machine.id }, data: { hostname: 'x' } }))).message).toMatch(/lock timeout/iu);
    expect(performance.now() - waited).toBeLessThan(1000);
    await released;
  });
});

// ─────────────────────────────── As quatro pistas ───────────────────────────────

const HELLO = { os: 'linux' as const, hostname: 'vm-4x', agentVersion: '0.8.1', gpuCount: 4, gpuNames: [] };

const filesOf = (jobNumber: number, f: number) => {
  const pad = String(f).padStart(4, '0');
  return [
    { name: `CENA04${pad}.png`, bytes: 16_000_000 + f, key: `frames/job-${jobNumber}/CENA04${pad}.png` },
    { name: `AOV/CENA04_AOV_Cryptomatte${pad}.exr`, bytes: 9_000_000 + f, key: `frames/job-${jobNumber}/AOV/CENA04_AOV_Cryptomatte${pad}.exr` },
  ];
};

function framesOf(task: ClaimedTask): number[] {
  const out: number[] = [];
  if (task.frames === null) return out;
  for (let f = task.frames.start; f <= task.frames.end; f += task.frames.step) out.push(f);
  return out;
}

/** A VM 4× da queda: uma máquina com 4 pistas. */
async function vm(name = 'VM-4X'): Promise<TestMachine> {
  const machine = await makeMachine(db, name);
  await hello(machineCtx(db, machine, T0), { ...HELLO, renderLanes: 4 });
  return machine;
}

describe('four lanes on one job', () => {
  it('a heartbeat never waits for the job row: the lease is renewed, and new progress waits for the next heartbeat', async () => {
    const job = await makeJob(userCtx(db, admin, T0), { name: 'CENA04', frames: '180-219', chunkSize: 10, submit: true });
    await skipProbes(db);
    const machine = await vm();
    const task = (await claim(machineCtx(db, machine, at(1)), { slot: 'render', lane: 0 })).task as ClaimedTask;
    // Alguém segura a linha do job (o engasgo que, na 0.8.0, travava todo sinal de vida do job).
    const { released } = await holdRow('Job', job.id, 1500);
    expect(await elapsed(heartbeat(machineCtx(db, machine, at(20)), { taskId: task.id, framesDone: 0 }))).toBeLessThan(700);
    // Com 3 frames novos no disco, também não espera: o aluguel renova, e o progresso fica para depois.
    expect(await elapsed(heartbeat(machineCtx(db, machine, at(35)), { taskId: task.id, framesDone: 3 }))).toBeLessThan(700);
    expect(await db.task.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({ leaseUntil: at(35 + DEFAULT_TIMING.leaseSeconds), framesDone: 0 });
    await released;
    await heartbeat(machineCtx(db, machine, at(50)), { taskId: task.id, framesDone: 3 });
    expect((await db.task.findUniqueOrThrow({ where: { id: task.id } })).framesDone).toBe(3);
    expect((await db.job.findUniqueOrThrow({ where: { id: job.id } })).framesDone).toBe(3);
  });

  it('frames, heartbeats, ends and claims of 4 lanes at once: no error, every frame once, the counts exact, DONE once', async () => {
    const job = await makeJob(userCtx(db, admin, T0), { name: 'CENA04', frames: '1-120', chunkSize: 10, submit: true });
    await skipProbes(db);
    const machine = await vm();
    let clock = 10;
    const now = (): Date => at((clock += 1));

    async function lane(index: number): Promise<number> {
      let tasks = 0;
      for (;;) {
        const task = (await claim(machineCtx(db, machine, now()), { slot: 'render', lane: index })).task;
        if (task === null) return tasks;
        tasks += 1;
        let done = 0;
        for (const f of framesOf(task)) {
          done += 1;
          // O frame ao vivo e o sinal de vida da mesma pista ao mesmo tempo (o agente: duas filas independentes).
          await Promise.all([
            frame(machineCtx(db, machine, now()), task.id, { frame: f, files: filesOf(job.number, f) }),
            heartbeat(machineCtx(db, machine, now()), { taskId: task.id, framesDone: done }),
          ]);
        }
        const report = framesOf(task).flatMap((f) => filesOf(job.number, f).map((file) => ({ ...file, frame: f })));
        await complete(machineCtx(db, machine, now()), task.id, { framesDone: done, renderSeconds: 1590, files: report });
      }
    }
    // As quatro pistas, o worker e o painel, ao mesmo tempo.
    const panel = (async () => {
      for (let i = 0; i < 5; i += 1) {
        await getJobDetail({ ...userCtx(db, admin, now()), storage: fakeStorage() }, { number: job.number });
        await reclaimLostTasks(systemCtx(db, now()));
      }
    })();
    const perLane = await Promise.all([0, 1, 2, 3].map((index) => lane(index)));
    await panel;

    expect(perLane.reduce((sum, n) => sum + n, 0)).toBe(12);
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: 'DONE', tasksTotal: 12, tasksDone: 12, tasksFailed: 0, framesDone: 120 });
    const tasks = await db.task.findMany({ where: { jobId: job.id, kind: 'RENDER' } });
    expect(tasks.every((task) => task.status === 'DONE' && task.framesSaved === task.frameCount && task.framesDone === task.frameCount)).toBe(true);
    expect(await db.outputFile.count({ where: { jobId: job.id } })).toBe(240);
    const perFrame = await db.outputFile.groupBy({ by: ['frame'], where: { jobId: job.id }, _count: { _all: true } });
    expect(perFrame.length).toBe(120);
    expect(perFrame.every((row) => row._count._all === 2)).toBe(true);
    expect(await db.jobEvent.count({ where: { jobId: job.id, kind: 'job.done' } })).toBe(1);
    // As 4 pistas de verdade: as tentativas dizem as 4.
    expect(new Set((await db.taskAttempt.findMany({ where: { machineId: machine.id }, select: { lane: true } })).map((row) => row.lane))).toEqual(new Set([0, 1, 2, 3]));
  });

  it('two lanes end the last two tasks at the same instant: the job is DONE once, with the counts exact', async () => {
    for (let round = 0; round < 5; round += 1) {
      await resetDb(db);
      admin = await makeUser(db, 'admin@example.com', 'ADMIN');
      const job = await makeJob(userCtx(db, admin, T0), { name: 'Last two', frames: '1-20', chunkSize: 10, submit: true });
      await skipProbes(db);
      const machine = await vm();
      const tasks = await Promise.all([0, 1].map(async (index) => (await claim(machineCtx(db, machine, at(1)), { slot: 'render', lane: index })).task as ClaimedTask));
      await Promise.all(
        tasks.map((task) => {
          const report = framesOf(task).flatMap((f) => filesOf(job.number, f).map((file) => ({ ...file, frame: f })));
          return complete(machineCtx(db, machine, at(100)), task.id, { framesDone: 10, renderSeconds: 100, files: report });
        }),
      );
      expect(await db.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: 'DONE', tasksTotal: 2, tasksDone: 2, framesDone: 20 });
      expect(await db.jobEvent.count({ where: { jobId: job.id, kind: 'job.done' } })).toBe(1);
      expect(await db.outputFile.count({ where: { jobId: job.id } })).toBe(40);
    }
  });
});

// ─────────────────────────────── O silêncio geral ───────────────────────────────

describe('the global silence (the worker, src/lib/jobs/silence.ts)', () => {
  /** Uma volta do worker: o estado do silêncio e os aluguéis vencidos. */
  async function tick(watch: SilenceWatch, now: Date): Promise<{ watch: SilenceWatch; requeued: number; held: number }> {
    const ctx = systemCtx(db, now);
    const next = watchSilence(watch, now, await lastAgentContact(ctx), DEFAULT_TIMING);
    const result = await reclaimExpiredLeases(ctx, (leaseUntil) => holdsLease(next, now, leaseUntil, DEFAULT_TIMING));
    return { watch: next, ...result };
  }

  async function twoMachinesRendering() {
    await makeJob(userCtx(db, admin, T0), { name: 'Silence', frames: '1-20', chunkSize: 10, submit: true });
    await skipProbes(db);
    const a = await makeMachine(db, 'A');
    const b = await makeMachine(db, 'B');
    const taskA = (await claim(machineCtx(db, a, at(10)), {})).task as ClaimedTask;
    const taskB = (await claim(machineCtx(db, b, at(10)), {})).task as ClaimedTask;
    return { a, b, taskA, taskB };
  }

  it('the machine that vanished while the others were heard loses its task, as before', async () => {
    const { a, taskA, taskB } = await twoMachinesRendering();
    // A manda sinal de vida a cada 15 s; B sumiu depois do claim (aluguel até 190).
    for (let t = 25; t <= 205; t += 15) await heartbeat(machineCtx(db, a, at(t)), { taskId: taskA.id, framesDone: 0 });
    const result = await tick(silenceAtStart(at(-1000)), at(206));
    expect(result).toMatchObject({ requeued: 1, held: 0 });
    expect((await db.task.findUniqueOrThrow({ where: { id: taskB.id } })).status).toBe('QUEUED');
    expect((await db.task.findUniqueOrThrow({ where: { id: taskA.id } })).status).toBe('RUNNING');
  });

  it('nobody heard (the server down): no lease runs out; heard again, each task gets a whole lease, and the silent one goes after it', async () => {
    const { a, taskA, taskB } = await twoMachinesRendering();
    let watch = silenceAtStart(at(-1000));
    // O servidor para de ouvir as duas logo depois do claim (às 10): os aluguéis vencem às 190.
    for (let t = 25; t <= 220; t += 15) {
      const step = await tick(watch, at(t));
      watch = step.watch;
      expect(step.requeued).toBe(0);
    }
    expect((await tick(watch, at(220))).held).toBe(2);
    expect(await db.task.count({ where: { status: 'RUNNING' } })).toBe(2);
    // Às 230 o servidor volta: o sinal de vida de A chega (renova A); B continua calada.
    await heartbeat(machineCtx(db, a, at(230)), { taskId: taskA.id, framesDone: 0 });
    let step = await tick(watch, at(235));
    watch = step.watch;
    expect(watch.until).toEqual(at(235));
    expect(step).toMatchObject({ requeued: 0, held: 1 });
    // Um aluguel inteiro depois da volta (235 + 180 = 415), B ainda calada: era a máquina.
    for (let t = 245; t <= 410; t += 15) await heartbeat(machineCtx(db, a, at(t)), { taskId: taskA.id, framesDone: 0 });
    step = await tick(watch, at(414));
    expect(step).toMatchObject({ requeued: 0, held: 1 });
    step = await tick(step.watch, at(416));
    expect(step).toMatchObject({ requeued: 1, held: 0 });
    expect((await db.task.findUniqueOrThrow({ where: { id: taskB.id } })).status).toBe('QUEUED');
    expect((await db.task.findUniqueOrThrow({ where: { id: taskA.id } })).status).toBe('RUNNING');
    expect(await db.jobEvent.count({ where: { kind: 'task.lost' } })).toBe(1);
  });
});
