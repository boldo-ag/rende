/**
 * O MARCO 5 no banco de verdade (`npm run test:db`): os dois lados da máquina no `claim`, o worker
 * pedindo para ceder (`requestYields`), o `yield: true` no sinal de vida, o corte da tarefa no
 * `yield`, a máquina que mexe no que não é dela (409), a tela ("Yielding", "making room") e a
 * rodada inteira: duas máquinas num job longo, o urgente chega, as duas cedem e o resto volta.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { claim, complete, heartbeat, yieldTo } from '@/lib/agent/api';
import type { ClaimedTask } from '@/lib/agent/protocol';
import { ConflictError, ValidationError } from '@/lib/errors';
import { runJobAction } from '@/lib/jobs/commands';
import { requestYields } from '@/lib/jobs/preempt';
import { getJobDetail } from '@/lib/jobs/read';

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

async function claimAs(machine: TestMachine, now: Date, slot?: 'render' | 'probe'): Promise<ClaimedTask> {
  const task = (await claim(machineCtx(db, machine, now), slot === undefined ? {} : { slot })).task;
  if (task === null) throw new Error(`${machine.name} got no task`);
  return task;
}

const taskRow = (id: string) => db.task.findUniqueOrThrow({ where: { id } });
const jobRow = (id: string) => db.job.findUniqueOrThrow({ where: { id } });

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

/** Os arquivos de saída "renderizados" destes frames. */
const files = (frames: readonly number[]) => frames.map((frame) => ({ name: `shot${String(frame).padStart(4, '0')}.png`, bytes: 10, frame }));

// ─────────────────────────────── Os dois lados ───────────────────────────────

describe('the two sides of a machine (claim slot)', () => {
  it('gives only probes on the probe side; the render side still takes the probe first', async () => {
    const rendering = await makeJob(userCtx(db, admin, T0), { name: 'Rendering', frames: '1-20', submit: true });
    await skipProbes(db);
    const machine = await makeMachine(db, 'BOTH');
    // Só render na fila: o lado de probe não leva nada.
    expect((await claim(machineCtx(db, machine, at(1)), { slot: 'probe' })).task).toBeNull();

    const draft = await makeJob(userCtx(db, admin, at(2)), { name: 'Draft' });
    const render = await claimAs(machine, at(3), 'render');
    // O lado de render pega o probe primeiro (o de sempre)...
    expect(render).toMatchObject({ kind: 'PROBE', job: { number: draft.number } });
    expect(await claimAs(await makeMachine(db, 'OTHER'), at(4))).toMatchObject({ kind: 'RENDER', job: { number: rendering.number } });
  });

  it('asking for a probe while rendering is normal: the render goes on, and each side is recorded', async () => {
    const job = await makeJob(userCtx(db, admin, T0), { name: 'Long', frames: '1-20', submit: true });
    await skipProbes(db);
    const machine = await makeMachine(db, 'BUSY', { lastJobId: undefined });
    const render = await claimAs(machine, at(1));
    const draft = await makeJob(userCtx(db, admin, at(2)), { name: 'Draft' });
    const probe = await claimAs(machine, at(3), 'probe');
    expect(probe).toMatchObject({ kind: 'PROBE', job: { number: draft.number } });
    expect(await taskRow(render.id)).toMatchObject({ status: 'RUNNING', machineId: machine.id });
    expect(await db.taskAttempt.findMany({ where: { machineId: machine.id }, orderBy: { startedAt: 'asc' }, select: { slot: true, outcome: true } })).toEqual([
      { slot: 'RENDER', outcome: 'RUNNING' },
      { slot: 'PROBE', outcome: 'RUNNING' },
    ]);
    // O probe ao lado não tira a preferência do job que a máquina renderiza.
    expect((await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).lastJobId).toBe(job.id);
    // E cada um manda o próprio sinal de vida.
    expect(await heartbeat(machineCtx(db, machine, at(10)), { taskId: render.id, framesDone: 2 })).toMatchObject({ stop: false, yield: false });
    expect(await heartbeat(machineCtx(db, machine, at(10)), { taskId: probe.id, framesDone: 0 })).toMatchObject({ stop: false, yield: false });
  });

  it('asking on a side while holding a task on THAT side: the old one goes back as LOST (the agent restarted)', async () => {
    await makeJob(userCtx(db, admin, T0), { name: 'Long', frames: '1-20', submit: true });
    await skipProbes(db);
    const machine = await makeMachine(db, 'RESTART');
    const render = await claimAs(machine, at(1));
    await makeJob(userCtx(db, admin, at(2)), { name: 'Draft A' });
    await makeJob(userCtx(db, admin, at(3)), { name: 'Draft B' });
    const probe = await claimAs(machine, at(4), 'probe');

    // O lado de probe reiniciou: o probe antigo volta, o render segue.
    const again = await claimAs(machine, at(5), 'probe');
    expect((await db.taskAttempt.findFirstOrThrow({ where: { taskId: probe.id }, orderBy: { startedAt: 'asc' } })).outcome).toBe('LOST');
    expect(await taskRow(render.id)).toMatchObject({ status: 'RUNNING', machineId: machine.id });
    // O lado de render reiniciou (o agente de antes manda `{}`): o render volta, o probe segue.
    const renderAgain = await claimAs(machine, at(6));
    expect(renderAgain).toMatchObject({ id: render.id, attempt: 2 });
    expect(await taskRow(again.id)).toMatchObject({ status: 'RUNNING', machineId: machine.id });
    expect((await taskRow(render.id)).failures).toBe(0);
  });

  it('holds at most one probe: with the probe side busy, the render side takes only renders', async () => {
    const long = await makeJob(userCtx(db, admin, T0), { name: 'Long', frames: '1-20', submit: true });
    await skipProbes(db);
    await makeJob(userCtx(db, admin, at(1)), { name: 'Draft A' });
    await makeJob(userCtx(db, admin, at(2)), { name: 'Draft B' });
    const machine = await makeMachine(db, 'ONE-PROBE');
    expect(await claimAs(machine, at(3), 'probe')).toMatchObject({ kind: 'PROBE' });
    expect(await claimAs(machine, at(4), 'render')).toMatchObject({ kind: 'RENDER', job: { number: long.number } });
    expect(await db.task.count({ where: { machineId: machine.id, status: 'RUNNING', kind: 'PROBE' } })).toBe(1);
  });
});

// ─────────────────────────────── Quem cede ───────────────────────────────

describe('requestYields — the worker makes room for an urgent job', () => {
  async function busyFarm() {
    const normal = await makeJob(userCtx(db, admin, T0), { name: 'Normal', frames: '1-100', chunkSize: 10, priority: 50, submit: true });
    await skipProbes(db);
    const a = await makeMachine(db, 'A');
    const b = await makeMachine(db, 'B');
    const ta = await claimAs(a, at(1));
    const tb = await claimAs(b, at(2));
    return { normal, a, b, ta, tb };
  }

  it('asks one busy machine per waiting urgent task, records why, and answers yield on the heartbeat', async () => {
    const { normal, a, b, ta, tb } = await busyFarm();
    const urgent = await makeJob(userCtx(db, admin, at(10)), { name: 'Urgent', frames: '1-20', chunkSize: 10, priority: 90, submit: true });
    await skipProbes(db);
    expect(await heartbeat(machineCtx(db, a, at(11)), { taskId: ta.id, framesDone: 1 })).toMatchObject({ yield: false });

    const picks = await requestYields(systemCtx(db, at(15)));
    expect(picks.map((pick) => pick.taskId).sort()).toEqual([ta.id, tb.id].sort());
    expect(await taskRow(ta.id)).toMatchObject({ yieldRequestedAt: at(15), yieldForJobId: urgent.id, status: 'RUNNING' });
    const events = await db.jobEvent.findMany({ where: { jobId: normal.id, kind: 'task.yielding' }, orderBy: { message: 'asc' } });
    expect(events.map((event) => event.message)).toEqual([
      `Frames 1-10 paused to make room for urgent job #${urgent.number}.`,
      `Frames 11-20 paused to make room for urgent job #${urgent.number}.`,
    ]);
    expect(events.map((event) => event.machineId).sort()).toEqual([a.id, b.id].sort());
    expect(await heartbeat(machineCtx(db, a, at(16)), { taskId: ta.id, framesDone: 2 })).toEqual({ stop: false, leaseSeconds: 180, yield: true, update: false });
    expect(await heartbeat(machineCtx(db, b, at(16)), { taskId: tb.id, framesDone: 2 })).toMatchObject({ yield: true });

    // A próxima volta não pede de novo: as duas já cedem.
    expect(await requestYields(systemCtx(db, at(30)))).toEqual([]);

    // A tela: "Yielding" na tarefa, e quantas máquinas abrem espaço no urgente.
    const normalScreen = await getJobDetail(userCtx(db, admin, at(31)), { number: normal.number });
    expect(normalScreen?.framesView.groups.filter((group) => group.statusLabel === 'Yielding').map((group) => group.label)).toEqual(['Frames 1-10', 'Frames 11-20']);
    expect(normalScreen?.framesView.groups.find((group) => group.label === 'Frames 1-10')?.tone).toBe('caution');
    expect((await getJobDetail(userCtx(db, admin, at(31)), { number: urgent.number }))?.makingRoom).toBe('2 machines making room');
    expect(normalScreen?.makingRoom).toBeNull();
  });

  it('asks only as many as wait: the lowest priority first, then the task that started last', async () => {
    const low = await makeJob(userCtx(db, admin, T0), { name: 'Low', frames: '1-10', priority: 20, submit: true });
    const mid = await makeJob(userCtx(db, admin, T0), { name: 'Mid', frames: '1-20', priority: 50, submit: true });
    await skipProbes(db);
    const machines = [await makeMachine(db, 'M1'), await makeMachine(db, 'M2'), await makeMachine(db, 'M3')];
    // M1 e M2 no Mid (prioridade 50, pegam primeiro), M3 no Low.
    const first = await claimAs(machines[0]!, at(1));
    const second = await claimAs(machines[1]!, at(2));
    const lowTask = await claimAs(machines[2]!, at(3));
    expect([first.job.number, second.job.number, lowTask.job.number]).toEqual([mid.number, mid.number, low.number]);

    await makeJob(userCtx(db, admin, at(10)), { name: 'Urgent', frames: '1-20', chunkSize: 10, priority: 80, submit: true });
    await skipProbes(db);
    const picks = await requestYields(systemCtx(db, at(11)));
    // Duas esperam: a de menor prioridade (Low) e, no empate do Mid, a que começou por último.
    expect(picks.map((pick) => pick.taskId)).toEqual([lowTask.id, second.id]);
  });

  it('does nothing for a job that is not urgent, is paused, or is served by a free machine; and never with a probe', async () => {
    await busyFarm();
    await makeJob(userCtx(db, admin, at(5)), { name: 'Almost', frames: '1-10', priority: 75, submit: true });
    await skipProbes(db);
    expect(await requestYields(systemCtx(db, at(6)))).toEqual([]);

    const urgent = await makeJob(userCtx(db, admin, at(7)), { name: 'Urgent', frames: '1-10', priority: 90, submit: true });
    await skipProbes(db);
    await runJobAction(userCtx(db, admin, at(8)), { number: urgent.number, action: 'pause' });
    expect(await requestYields(systemCtx(db, at(9)))).toEqual([]);
    await runJobAction(userCtx(db, admin, at(10)), { number: urgent.number, action: 'resume' });

    // Uma máquina livre, viva e do sistema certo, pega a tarefa sozinha.
    const idle = await makeMachine(db, 'IDLE');
    await db.machine.update({ where: { id: idle.id }, data: { lastSeenAt: at(5) } });
    expect(await requestYields(systemCtx(db, at(11)))).toEqual([]);
    // Calada há mais de 30 s, ela não conta: aí uma ocupada cede.
    expect(await requestYields(systemCtx(db, at(40)))).toHaveLength(1);
  });

  it('never asks a probe, nor a machine of another system than the urgent job asks for', async () => {
    await makeJob(userCtx(db, admin, T0), { name: 'Normal', frames: '1-10', submit: true });
    await skipProbes(db);
    const linux = await makeMachine(db, 'LINUX', { os: 'linux' });
    expect(await claimAs(linux, at(1))).toMatchObject({ kind: 'RENDER' });
    await makeJob(userCtx(db, admin, at(2)), { name: 'Draft' });
    const reader = await makeMachine(db, 'READER', { os: 'windows' });
    expect(await claimAs(reader, at(3))).toMatchObject({ kind: 'PROBE' });
    await makeJob(userCtx(db, admin, at(4)), { name: 'Windows only', frames: '1-10', priority: 90, requiresOs: 'windows', submit: true });
    await db.task.updateMany({ where: { kind: 'PROBE', status: 'QUEUED' }, data: { status: 'DONE' } });
    // A Linux não serve ao job; a Windows só lê uma cena (sem render): é livre, e pega a tarefa sozinha.
    expect(await requestYields(systemCtx(db, at(5)))).toEqual([]);
  });
});

// ─────────────────────────────── O corte ───────────────────────────────

describe('yield — the machine made room at the end of a frame', () => {
  async function yielding(frames = '1-30', chunkSize = 10) {
    const normal = await makeJob(userCtx(db, admin, T0), { name: 'Normal', frames, chunkSize, submit: true });
    await skipProbes(db);
    const machine = await makeMachine(db, 'CUT');
    const task = await claimAs(machine, at(1));
    const urgent = await makeJob(userCtx(db, admin, at(5)), { name: 'Urgent', frames: '1-10', priority: 90, submit: true });
    await skipProbes(db);
    expect(await requestYields(systemCtx(db, at(6)))).toHaveLength(1);
    return { normal, machine, task, urgent };
  }

  it('keeps the frames done, and sends the rest back as a new task (index = the job max + 1)', async () => {
    const { normal, machine, task, urgent } = await yielding();
    expect(await yieldTo(machineCtx(db, machine, at(20)), task.id, { framesDone: 3, renderSeconds: 240, files: files([1, 2, 3]) })).toEqual({ ok: true, kept: 3, requeued: 7 });

    expect(await taskRow(task.id)).toMatchObject({ status: 'DONE', frameStart: 1, frameEnd: 3, frameCount: 3, framesDone: 3, machineId: null, yieldRequestedAt: null, yieldForJobId: null });
    const rest = await db.task.findFirstOrThrow({ where: { jobId: normal.id, frameStart: 4 } });
    expect(rest).toMatchObject({ kind: 'RENDER', status: 'QUEUED', index: 4, frameStart: 4, frameEnd: 10, frameStep: 1, frameCount: 7, attempts: 0, failures: 0 });
    expect(await db.taskAttempt.findFirstOrThrow({ where: { taskId: task.id } })).toMatchObject({ outcome: 'YIELDED', framesDone: 3, renderSeconds: 240, finishedAt: at(20) });
    expect(await db.outputFile.count({ where: { jobId: normal.id } })).toBe(3);
    expect(await jobRow(normal.id)).toMatchObject({ status: 'RENDERING', tasksTotal: 4, tasksDone: 1, tasksFailed: 0, framesDone: 3, frameCount: 30 });
    const event = await db.jobEvent.findFirstOrThrow({ where: { jobId: normal.id, kind: 'task.yielded' } });
    expect(event.message).toBe(`Frames 1-3 done on CUT; frames 4-10 went back to the queue to make room for urgent job #${urgent.number}.`);

    // Livre, a máquina pega o urgente (a prioridade vem primeiro)...
    expect(await claimAs(machine, at(21))).toMatchObject({ job: { number: urgent.number } });
    // ...e o resto volta no lugar dos frames dele, antes dos blocos seguintes do mesmo job.
    expect(await claimAs(await makeMachine(db, 'NEXT'), at(22))).toMatchObject({ id: rest.id, frames: { start: 4, end: 10 } });
    // A lista mostra as tarefas na ordem dos frames.
    const listed = (await getJobDetail(userCtx(db, admin, at(23)), { number: normal.number }))?.framesView;
    expect((listed?.groups ?? []).map((group) => group.label)).toEqual([
      'Scene analysis',
      'Frames 1-3',
      'Frames 4-10',
      'Frames 11-20',
      'Frames 21-30',
    ]);
  });

  it('cuts a stepped task right (1-19x2, 3 done: 1, 3, 5)', async () => {
    const { normal, machine, task } = await yielding('1-19x2', 10);
    await yieldTo(machineCtx(db, machine, at(20)), task.id, { framesDone: 3, renderSeconds: 1, files: files([1, 3, 5]) });
    expect(await taskRow(task.id)).toMatchObject({ frameStart: 1, frameEnd: 5, frameStep: 2, frameCount: 3 });
    expect(await db.task.findFirstOrThrow({ where: { jobId: normal.id, status: 'QUEUED' } })).toMatchObject({ frameStart: 7, frameEnd: 19, frameStep: 2, frameCount: 7 });
  });

  it('with no frame done, the whole task goes back to the queue, without a failure', async () => {
    const { normal, machine, task } = await yielding();
    expect(await yieldTo(machineCtx(db, machine, at(20)), task.id, { framesDone: 0, renderSeconds: 4 })).toEqual({ ok: true, kept: 0, requeued: 10 });
    expect(await taskRow(task.id)).toMatchObject({ status: 'QUEUED', frameEnd: 10, machineId: null, failures: 0, framesDone: 0, yieldRequestedAt: null });
    expect(await db.task.count({ where: { jobId: normal.id, kind: 'RENDER' } })).toBe(3);
    expect(await db.taskAttempt.findFirstOrThrow({ where: { taskId: task.id } })).toMatchObject({ outcome: 'YIELDED', framesDone: 0 });
  });

  it('with every frame done, it is a complete', async () => {
    const { normal, machine, task } = await yielding();
    await yieldTo(machineCtx(db, machine, at(20)), task.id, { framesDone: 10, renderSeconds: 9, files: files([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) });
    expect(await taskRow(task.id)).toMatchObject({ status: 'DONE', frameEnd: 10, frameCount: 10 });
    expect(await db.taskAttempt.findFirstOrThrow({ where: { taskId: task.id } })).toMatchObject({ outcome: 'DONE' });
    expect(await db.task.count({ where: { jobId: normal.id, kind: 'RENDER' } })).toBe(3);
  });

  it('refuses files of frames that were not done (422), a task the machine does not hold (409), and a probe; nothing changes', async () => {
    const { machine, task } = await yielding();
    expect(await rejection(yieldTo(machineCtx(db, machine, at(20)), task.id, { framesDone: 2, renderSeconds: 1, files: files([1, 2, 3]) }))).toBeInstanceOf(ValidationError);
    expect(await rejection(yieldTo(machineCtx(db, machine, at(20)), task.id, { framesDone: 11, renderSeconds: 1 }))).toBeInstanceOf(ValidationError);
    expect(await taskRow(task.id)).toMatchObject({ status: 'RUNNING', frameEnd: 10 });

    const intruder = await makeMachine(db, 'INTRUDER');
    expect(await rejection(yieldTo(machineCtx(db, intruder, at(21)), task.id, { framesDone: 1, renderSeconds: 1 }))).toMatchObject({ status: 409, reason: 'TASK_NOT_HELD' });

    await makeJob(userCtx(db, admin, at(22)), { name: 'Draft' });
    const probe = await claimAs(intruder, at(23));
    expect(probe.kind).toBe('PROBE');
    expect(await rejection(yieldTo(machineCtx(db, intruder, at(24)), probe.id, { framesDone: 0, renderSeconds: 1 }))).toBeInstanceOf(ConflictError);
    expect(await taskRow(task.id)).toMatchObject({ status: 'RUNNING', machineId: machine.id });
  });

  it('a cancel clears the request (the heartbeat says stop, not yield)', async () => {
    const { normal, machine, task } = await yielding();
    await runJobAction(userCtx(db, admin, at(20)), { number: normal.number, action: 'cancel' });
    expect(await taskRow(task.id)).toMatchObject({ status: 'CANCELED', yieldRequestedAt: null, yieldForJobId: null });
    expect(await heartbeat(machineCtx(db, machine, at(21)), { taskId: task.id, framesDone: 3 })).toEqual({ stop: true, reason: 'canceled' });
  });
});

// ─────────────────────────────── A rodada inteira ───────────────────────────────

describe('two machines on a long job, an urgent job arrives', () => {
  it('both make room at the end of their frame, render the urgent job, and the rest comes back: no frame twice, none lost', async () => {
    const normal = await makeJob(userCtx(db, admin, T0), { name: 'Normal', frames: '1-60', chunkSize: 10, priority: 50, submit: true });
    await skipProbes(db);
    const machines = [await makeMachine(db, 'A'), await makeMachine(db, 'B')];
    const held = new Map<string, ClaimedTask>();
    for (const [i, machine] of machines.entries()) held.set(machine.id, await claimAs(machine, at(i + 1)));

    const urgent = await makeJob(userCtx(db, admin, at(30)), { name: 'Urgent', frames: '1-20', chunkSize: 10, priority: 90, submit: true });
    await skipProbes(db);
    expect(await requestYields(systemCtx(db, at(31)))).toHaveLength(2);

    // Cada uma termina o frame em que estava (A no 4º, B no 2º) e cede.
    const keptBy = new Map([
      [machines[0]!.id, 4],
      [machines[1]!.id, 2],
    ]);
    for (const machine of machines) {
      const task = held.get(machine.id)!;
      expect(await heartbeat(machineCtx(db, machine, at(40)), { taskId: task.id, framesDone: 3 })).toMatchObject({ yield: true });
      const kept = keptBy.get(machine.id)!;
      const done = Array.from({ length: kept }, (_, i) => (task.frames?.start ?? 0) + i);
      await yieldTo(machineCtx(db, machine, at(45)), task.id, { framesDone: kept, renderSeconds: kept * 80, files: files(done) });
      // Livre, pega o urgente.
      held.set(machine.id, await claimAs(machine, at(46)));
      expect(held.get(machine.id)?.job.number).toBe(urgent.number);
    }
    expect(await requestYields(systemCtx(db, at(47)))).toEqual([]);

    // Daqui em diante, cada uma termina o que tem e pede mais, até a fila esvaziar.
    let now = 50;
    for (let round = 0; round < 50; round += 1) {
      let worked = false;
      for (const machine of machines) {
        const task = held.get(machine.id);
        if (task === undefined) continue;
        const frames = task.frames!;
        const list = Array.from({ length: frames.count }, (_, i) => frames.start + i * frames.step);
        await complete(machineCtx(db, machine, at(now)), task.id, { framesDone: frames.count, renderSeconds: 1, files: task.job.number === normal.number ? files(list) : [] });
        now += 1;
        const next = (await claim(machineCtx(db, machine, at(now)), {})).task;
        now += 1;
        if (next === null) held.delete(machine.id);
        else held.set(machine.id, next);
        worked = true;
      }
      if (!worked) break;
    }

    expect(await jobRow(urgent.id)).toMatchObject({ status: 'DONE', framesDone: 20, tasksDone: 2 });
    expect(await jobRow(normal.id)).toMatchObject({ status: 'DONE', framesDone: 60, frameCount: 60, tasksTotal: 8, tasksDone: 8, tasksFailed: 0 });
    // As tarefas feitas cobrem 1-60, cada frame uma vez só; e cada frame tem um arquivo só.
    const tasks = await db.task.findMany({ where: { jobId: normal.id, kind: 'RENDER' }, orderBy: { frameStart: 'asc' } });
    const covered = tasks.flatMap((task) => Array.from({ length: task.frameCount }, (_, i) => (task.frameStart ?? 0) + i * (task.frameStep ?? 1)));
    expect(covered).toEqual(Array.from({ length: 60 }, (_, i) => i + 1));
    expect(tasks.map((task) => `${task.frameStart}-${task.frameEnd}`)).toEqual(['1-4', '5-10', '11-12', '13-20', '21-30', '31-40', '41-50', '51-60']);
    const outputs = await db.outputFile.findMany({ where: { jobId: normal.id }, select: { frame: true } });
    expect(outputs.map((output) => output.frame).sort((x, y) => (x ?? 0) - (y ?? 0))).toEqual(Array.from({ length: 60 }, (_, i) => i + 1));
    const outcomes = await db.taskAttempt.groupBy({ by: ['outcome'], where: { task: { jobId: normal.id } }, _count: { _all: true } });
    expect(Object.fromEntries(outcomes.map((group) => [group.outcome, group._count._all]))).toEqual({ YIELDED: 2, DONE: 6 });
  });
});
