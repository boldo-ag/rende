/**
 * AS PISTAS (0.8.0) no banco de verdade (`npm run test:db`): o `hello` com as pistas, o `claim` com a
 * pista (uma tarefa por pista, a pista que a máquina não tem), o agente que reiniciou UMA pista (só a
 * tarefa dela volta, cortada nos frames registrados), o agente que voltou com menos pistas, um probe
 * por máquina, o agente de antes (pista 0 de uma pista), a preempção contando pistas livres, os
 * tempos no `complete`, a tela de máquinas e o token pela linha de comando (`worker/cli/machine-token.ts`).
 */
import { execFile } from 'node:child_process';
import { join } from 'node:path';

import { afterAll, beforeEach, describe, expect, inject, it } from 'vitest';

import { claim, complete, frame, heartbeat, hello } from '@/lib/agent/api';
import type { ClaimedTask, TaskTimings } from '@/lib/agent/protocol';
import { hashMachineToken } from '@/lib/agent/token';
import { ConflictError } from '@/lib/errors';
import { requestYields } from '@/lib/jobs/preempt';
import { ensureMachineToken } from '@/lib/machines/commands';
import { listMachines } from '@/lib/machines/read';

import { at, machineCtx, makeJob, makeMachine, makeUser, openDb, resetDb, skipProbes, systemCtx, T0, userCtx, type TestMachine, type UserActor } from './support';

const db = openDb();
let admin: UserActor;

beforeEach(async () => {
  await resetDb(db);
  admin = await makeUser(db, 'admin@example.com', 'ADMIN');
});

afterAll(async () => {
  await db.$disconnect();
});

const HELLO = { os: 'linux' as const, hostname: 'vm', agentVersion: '0.8.0', gpuCount: 4, gpuNames: [] };

/** A máquina diz quantas pistas tem (o `hello` do agente 0.8.0). */
async function lanes(machine: TestMachine, count: number, now = T0): Promise<void> {
  const reply = await hello(machineCtx(db, machine, now), { ...HELLO, renderLanes: count });
  expect(reply.renderLanes).toBe(count);
}

async function claimOn(machine: TestMachine, now: Date, lane?: number, slot: 'render' | 'probe' = 'render'): Promise<ClaimedTask | null> {
  return (await claim(machineCtx(db, machine, now), { slot, ...(lane === undefined ? {} : { lane }) })).task;
}

async function claimed(machine: TestMachine, now: Date, lane?: number): Promise<ClaimedTask> {
  const task = await claimOn(machine, now, lane);
  if (task === null) throw new Error(`${machine.name} got no task on lane ${lane ?? '(none)'}`);
  return task;
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

const taskRow = (id: string) => db.task.findUniqueOrThrow({ where: { id } });
const attempts = (taskId: string) => db.taskAttempt.findMany({ where: { taskId }, orderBy: { startedAt: 'asc' }, select: { outcome: true, lane: true, slot: true } });

/** Um job longo, já mandado e com o probe lido: só render na fila. */
async function longJob(frames = '1-100', chunkSize = 10, priority = 50) {
  const job = await makeJob(userCtx(db, admin, T0), { name: 'Long', frames, chunkSize, priority, submit: true });
  await skipProbes(db);
  return job;
}

// ─────────────────────────────── hello e claim ───────────────────────────────

describe('render lanes in hello and claim', () => {
  it('stores the lanes from the hello; the agent before 0.8.0 says nothing and has one', async () => {
    const machine = await makeMachine(db, 'VM-A');
    const old = await hello(machineCtx(db, machine, T0), HELLO);
    expect(old.renderLanes).toBe(1);
    expect((await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).renderLanes).toBe(1);
    await lanes(machine, 2, at(1));
    expect((await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).renderLanes).toBe(2);
  });

  it('a two-lane machine holds one render task per lane, at the same time, and the lane goes on the attempt', async () => {
    const job = await longJob();
    const machine = await makeMachine(db, 'VM-2L');
    await lanes(machine, 2);
    const first = await claimed(machine, at(1), 0);
    const second = await claimed(machine, at(2), 1);
    expect(first.id).not.toBe(second.id);
    expect([first.job.number, second.job.number]).toEqual([job.number, job.number]);
    expect(await taskRow(first.id)).toMatchObject({ status: 'RUNNING', machineId: machine.id });
    expect(await taskRow(second.id)).toMatchObject({ status: 'RUNNING', machineId: machine.id });
    expect(await attempts(first.id)).toEqual([{ outcome: 'RUNNING', lane: 0, slot: 'RENDER' }]);
    expect(await attempts(second.id)).toEqual([{ outcome: 'RUNNING', lane: 1, slot: 'RENDER' }]);
    // Uma pista que a máquina não disse no hello: 409, e nada muda.
    const error = await rejection(claimOn(machine, at(3), 2));
    expect(error).toBeInstanceOf(ConflictError);
    expect((error as ConflictError).reason).toBe('LANE_NOT_OPEN');
    expect(await db.task.count({ where: { machineId: machine.id, status: 'RUNNING' } })).toBe(2);
    // Cada pista manda o próprio sinal de vida.
    expect(await heartbeat(machineCtx(db, machine, at(10)), { taskId: first.id, framesDone: 1 })).toMatchObject({ stop: false });
    expect(await heartbeat(machineCtx(db, machine, at(10)), { taskId: second.id, framesDone: 1 })).toMatchObject({ stop: false });
    // Uma máquina de uma pista não tem a pista 1.
    const single = await makeMachine(db, 'TOWER-1L');
    expect(((await rejection(claimOn(single, at(4), 1))) as ConflictError).reason).toBe('LANE_NOT_OPEN');
  });

  it('a lane that asks again while holding a task: only THAT task goes back (LOST), cut at the frames already saved', async () => {
    const job = await longJob();
    const machine = await makeMachine(db, 'VM-RESTART');
    await lanes(machine, 2);
    const zero = await claimed(machine, at(1), 0);
    const one = await claimed(machine, at(2), 1);
    // A pista 0 já registrou 3 frames ao vivo.
    for (const f of [1, 2, 3]) {
      const pad = String(f).padStart(4, '0');
      await frame(machineCtx(db, machine, at(5 + f)), zero.id, { frame: (zero.frames?.start ?? 1) + f - 1, files: [{ name: `shot${pad}.png`, bytes: 10, key: `frames/job-${job.number}/shot${pad}.png` }] });
    }
    // A pista 0 pede de novo (o laço dela reiniciou): a tarefa dela volta, cortada nos 3; a da pista 1 segue.
    const again = await claimed(machine, at(20), 0);
    expect(await taskRow(zero.id)).toMatchObject({ status: 'DONE', frameCount: 3, framesSaved: 3 });
    expect((await attempts(zero.id))[0]).toEqual({ outcome: 'LOST', lane: 0, slot: 'RENDER' });
    const rest = await db.task.findFirstOrThrow({ where: { jobId: job.id, frameStart: (zero.frames?.start ?? 1) + 3 } });
    expect(rest).toMatchObject({ frameEnd: zero.frames?.end, failures: 0 });
    expect(await taskRow(one.id)).toMatchObject({ status: 'RUNNING', machineId: machine.id });
    expect((await attempts(one.id))[0]).toEqual({ outcome: 'RUNNING', lane: 1, slot: 'RENDER' });
    // A pista 0 pegou o resto dela (o mesmo job, os frames seguintes vêm primeiro).
    expect(again.id).toBe(rest.id);
    expect((await attempts(again.id)).at(-1)).toEqual({ outcome: 'RUNNING', lane: 0, slot: 'RENDER' });
    expect(await db.task.count({ where: { machineId: machine.id, status: 'RUNNING' } })).toBe(2);
  });

  it('an agent back with fewer lanes: the task of a lane it does not have anymore goes back too', async () => {
    await longJob();
    const machine = await makeMachine(db, 'VM-SHRINK');
    await lanes(machine, 2);
    const zero = await claimed(machine, at(1), 0);
    const one = await claimed(machine, at(2), 1);
    await lanes(machine, 1, at(30));
    const fresh = await claimed(machine, at(31), 0);
    expect((await attempts(zero.id))[0]?.outcome).toBe('LOST');
    expect((await attempts(one.id))[0]?.outcome).toBe('LOST');
    expect(await db.task.count({ where: { machineId: machine.id, status: 'RUNNING' } })).toBe(1);
    expect(await taskRow(fresh.id)).toMatchObject({ status: 'RUNNING' });
  });

  it('the agent before 0.8.0 is lane 0 of a one-lane machine: asking again is the agent that restarted, as before', async () => {
    await longJob();
    const machine = await makeMachine(db, 'OLD-AGENT');
    await hello(machineCtx(db, machine, T0), HELLO);
    const first = (await claim(machineCtx(db, machine, at(1)), {})).task;
    const second = (await claim(machineCtx(db, machine, at(2)), {})).task;
    expect(first?.id).toBe(second?.id);
    expect(second?.attempt).toBe(2);
    expect(await attempts(first?.id ?? '')).toEqual([
      { outcome: 'LOST', lane: 0, slot: 'RENDER' },
      { outcome: 'RUNNING', lane: 0, slot: 'RENDER' },
    ]);
  });

  it('holds at most one probe per machine, across lanes and the probe side', async () => {
    const long = await longJob();
    await makeJob(userCtx(db, admin, at(1)), { name: 'Draft A' });
    await makeJob(userCtx(db, admin, at(2)), { name: 'Draft B' });
    const machine = await makeMachine(db, 'VM-PROBE');
    await lanes(machine, 2);
    // A pista 0 pega um probe (o lado de render pega o probe primeiro, como sempre)...
    expect(await claimed(machine, at(3), 0)).toMatchObject({ kind: 'PROBE' });
    // ...a pista 1 só pega render, e o lado de probe não leva nada enquanto isso.
    expect(await claimed(machine, at(4), 1)).toMatchObject({ kind: 'RENDER', job: { number: long.number } });
    expect(await claimOn(machine, at(5), 0, 'probe')).toBeNull();
    expect(await db.task.count({ where: { machineId: machine.id, status: 'RUNNING', kind: 'PROBE' } })).toBe(1);
  });

  it('keeps the timings of each frame on the attempt (complete)', async () => {
    await longJob('1-2', 2);
    const machine = await makeMachine(db, 'VM-TIMED');
    const task = await claimed(machine, at(1));
    const timings: TaskTimings = {
      redshiftLog: 'Debug',
      startupSeconds: 24.6,
      frames: [
        { frame: 1, seconds: 63.1, redshiftSeconds: 29.2, extractSeconds: 2.1, aovSeconds: 0.4, beforeSeconds: 3.3, afterSeconds: 27.9 },
        { frame: 2, seconds: 62.4, redshiftSeconds: 28.8, extractSeconds: 1.9, aovSeconds: 0.4, beforeSeconds: 3.1, afterSeconds: 27.7 },
      ],
    };
    await complete(machineCtx(db, machine, at(130)), task.id, { framesDone: 2, renderSeconds: 150, files: [], timings });
    expect((await db.taskAttempt.findFirstOrThrow({ where: { taskId: task.id } })).timings).toEqual(timings);
  });
});

// ─────────────────────────────── A preempção ───────────────────────────────

describe('requestYields counts free lanes, not free machines', () => {
  it('a two-lane machine with one render has a free lane: one urgent task waiting takes it, and nobody yields', async () => {
    await longJob();
    const machine = await makeMachine(db, 'VM-FREE');
    await lanes(machine, 2);
    await claimed(machine, at(1), 0);
    await makeJob(userCtx(db, admin, at(5)), { name: 'Urgent', frames: '1-10', chunkSize: 10, priority: 90, submit: true });
    await skipProbes(db);
    expect(await requestYields(systemCtx(db, at(10)))).toEqual([]);
  });

  it('two urgent tasks waiting: the free lane takes one, and the render of the other lane yields for the second', async () => {
    await longJob();
    const machine = await makeMachine(db, 'VM-BUSY');
    await lanes(machine, 2);
    const zero = await claimed(machine, at(1), 0);
    const urgent = await makeJob(userCtx(db, admin, at(5)), { name: 'Urgent', frames: '1-20', chunkSize: 10, priority: 90, submit: true });
    await skipProbes(db);
    const picks = await requestYields(systemCtx(db, at(10)));
    expect(picks).toEqual([{ taskId: zero.id, forJobId: urgent.id, forJobNumber: urgent.number }]);
    // A pista livre pega o urgente sozinha (a prioridade vem primeiro na fila).
    expect(await claimed(machine, at(11), 1)).toMatchObject({ job: { number: urgent.number } });
    expect(await heartbeat(machineCtx(db, machine, at(12)), { taskId: zero.id, framesDone: 1 })).toMatchObject({ yield: true });
  });

  it('both lanes busy: as many renders yield as urgent tasks wait (one machine, two lanes)', async () => {
    await longJob();
    const machine = await makeMachine(db, 'VM-FULL');
    await lanes(machine, 2);
    const zero = await claimed(machine, at(1), 0);
    const one = await claimed(machine, at(2), 1);
    await makeJob(userCtx(db, admin, at(5)), { name: 'Urgent', frames: '1-20', chunkSize: 10, priority: 90, submit: true });
    await skipProbes(db);
    const picks = await requestYields(systemCtx(db, at(10)));
    expect(picks.map((pick) => pick.taskId).sort()).toEqual([zero.id, one.id].sort());
  });
});

// ─────────────────────────────── A tela ───────────────────────────────

describe('the machines screen with two lanes', () => {
  it('shows both renders, in frame order', async () => {
    const job = await longJob();
    const machine = await makeMachine(db, 'VM-SCREEN');
    await lanes(machine, 2, at(1));
    await claimed(machine, at(1), 0);
    await claimed(machine, at(2), 1);
    const other = await makeJob(userCtx(db, admin, at(3)), { name: 'Other', frames: '1-10', chunkSize: 10, priority: 60, submit: true });
    await skipProbes(db);
    const second = await makeMachine(db, 'VM-MIXED');
    await lanes(second, 2, at(3));
    await claimed(second, at(4), 0);
    await claimed(second, at(5), 1);
    const rows = (await listMachines(userCtx(db, admin, at(6)))).rows;
    expect(rows.find((row) => row.name === 'VM-SCREEN')?.doing).toEqual({ jobNumber: job.number, label: `#${job.number} · frames 1-10 · frames 11-20` });
    expect(rows.find((row) => row.name === 'VM-MIXED')?.doing?.label).toBe(`#${job.number} · frames 21-30 · #${other.number} · frames 1-10`);
  });
});

// ─────────────────────────────── O token pela linha de comando ───────────────────────────────

describe('the machine token from the command line (worker/cli/machine-token.ts)', () => {
  it('ensureMachineToken: creates with a kind, refuses a new machine without one, and a new token revokes the old', async () => {
    const ctx = systemCtx(db, T0);
    const created = await ensureMachineToken(ctx, { name: 'VM-CLI', kind: 'CLOUD' });
    expect(created).toMatchObject({ created: true, machine: { name: 'VM-CLI', kind: 'CLOUD' } });
    expect(((await rejection(ensureMachineToken(ctx, { name: 'VM-NOPE' }))) as ConflictError).reason).toBe('MACHINE_KIND_NEEDED');
    const again = await ensureMachineToken(systemCtx(db, at(5)), { name: 'vm-cli' });
    expect(again).toMatchObject({ created: false, machine: { id: created.machine.id, name: 'VM-CLI' } });
    const tokens = await db.machineToken.findMany({ where: { machineId: created.machine.id }, orderBy: { createdAt: 'asc' } });
    expect(tokens.map((token) => [token.hash, token.revokedAt === null])).toEqual([
      [hashMachineToken(created.token), false],
      [hashMachineToken(again.token), true],
    ]);
  });

  it('prints ONLY the token on stdout (so it can be piped), and everything else on stderr', async () => {
    const run = (args: readonly string[]): Promise<{ code: number; stdout: string; stderr: string }> =>
      new Promise((resolve) => {
        execFile(
          join(process.cwd(), 'node_modules', '.bin', 'tsx'),
          ['worker/cli/machine-token.ts', ...args],
          { env: { ...process.env, DATABASE_URL: inject('databaseUrl'), NODE_ENV: 'production' }, timeout: 60_000 },
          (error, stdout, stderr) => resolve({ code: error === null ? 0 : typeof error.code === 'number' ? error.code : 1, stdout: String(stdout), stderr: String(stderr) }),
        );
      });
    const first = await run(['--name', 'VM-PIPE', '--kind', 'cloud']);
    expect(first.code).toBe(0);
    expect(first.stdout).toMatch(/^rende_m_[A-Za-z0-9_-]{43}\n$/u);
    expect(first.stderr).toContain('created VM-PIPE (CLOUD)');
    expect(first.stderr).not.toContain(first.stdout.trim());
    const machine = await db.machine.findFirstOrThrow({ where: { name: 'VM-PIPE' }, include: { tokens: true } });
    expect(machine.tokens.map((token) => token.hash)).toEqual([hashMachineToken(first.stdout.trim())]);

    const usage = await run(['--kind', 'CLOUD']);
    expect(usage).toMatchObject({ code: 64, stdout: '' });
    expect(usage.stderr).toContain('--name is required');
    const missing = await run(['--name', 'VM-UNKNOWN']);
    expect(missing).toMatchObject({ code: 1, stdout: '' });
    expect(missing.stderr).toContain('say its kind');
  });
});
