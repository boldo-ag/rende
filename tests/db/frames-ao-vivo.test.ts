/**
 * OS FRAMES AO VIVO (0.7.0) no banco de verdade (`npm run test:db`): a rota `tasks/:id/frames` (em
 * ordem, idempotente, só para quem segura a tarefa), os contadores (nada contado duas vezes), o
 * `complete` e o `yield` que chegam com frames já registrados, e o CORTE da tarefa que sai de RUNNING
 * sem terminar — falha, aluguel vencido, agente que reiniciou, `release` —: os frames registrados
 * ficam DONE e nunca são renderizados de novo; só o resto volta. E o agente de antes (sem a rota)
 * segue igual.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { claim, complete, fail, frame, heartbeat, release, yieldTo } from '@/lib/agent/api';
import type { ClaimedTask } from '@/lib/agent/protocol';
import { ConflictError, ValidationError } from '@/lib/errors';
import { runJobAction } from '@/lib/jobs/commands';
import { requestYields } from '@/lib/jobs/preempt';
import { reclaimLostTasks } from '@/lib/jobs/queue';
import { getJobDetail } from '@/lib/jobs/read';

import { fakeStorage } from '../support/fake-storage';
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

async function claimAs(machine: TestMachine, now: Date): Promise<ClaimedTask> {
  const task = (await claim(machineCtx(db, machine, now), {})).task;
  if (task === null) throw new Error(`${machine.name} got no task`);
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
const jobRow = (id: string) => db.job.findUniqueOrThrow({ where: { id } });

/** Os arquivos de um frame, como o agente registra (a imagem principal e o Cryptomatte, já no R2). */
const frameFiles = (jobNumber: number, f: number) => {
  const pad = String(f).padStart(4, '0');
  return [
    { name: `shot${pad}.png`, bytes: 100 + f, key: `frames/job-${jobNumber}/shot${pad}.png` },
    { name: `AOV/shot_AOV_Cryptomatte${pad}.exr`, bytes: 900 + f, key: `frames/job-${jobNumber}/AOV/shot_AOV_Cryptomatte${pad}.exr` },
  ];
};

/** Os mesmos arquivos, no formato do `complete` e do `yield` (com o frame). */
const reportOf = (jobNumber: number, frames: readonly number[]) => frames.flatMap((f) => frameFiles(jobNumber, f).map((file) => ({ ...file, frame: f })));

/** Uma máquina segurando a tarefa 1-10 de um job 1-30 (blocos de 10). */
async function rendering(frames = '1-30') {
  const job = await makeJob(userCtx(db, admin, T0), { name: 'Live', frames, chunkSize: 10, submit: true });
  await skipProbes(db);
  const machine = await makeMachine(db, 'LIVE');
  const task = await claimAs(machine, at(1));
  const save = (f: number, now = at(10 + f)) => frame(machineCtx(db, machine, now), task.id, { frame: f, files: frameFiles(job.number, f) });
  return { job, machine, task, save };
}

// ─────────────────────────────── A rota ───────────────────────────────

describe('tasks/:id/frames — a frame is saved as soon as it is written', () => {
  it('registers the files of the frame, counts it on the task and the job, and the panel shows it right away', async () => {
    const { job, machine, task, save } = await rendering();
    expect(await save(1)).toEqual({ ok: true, framesSaved: 1 });
    expect(await save(2)).toEqual({ ok: true, framesSaved: 2 });

    expect(await taskRow(task.id)).toMatchObject({ status: 'RUNNING', framesSaved: 2, framesDone: 2 });
    expect(await jobRow(job.id)).toMatchObject({ framesDone: 2, tasksDone: 0, status: 'RENDERING' });
    expect(await db.taskAttempt.findFirstOrThrow({ where: { taskId: task.id } })).toMatchObject({ outcome: 'RUNNING', framesDone: 2 });
    const rows = await db.outputFile.findMany({ where: { jobId: job.id }, orderBy: { name: 'asc' }, select: { name: true, frame: true, bytes: true, key: true, taskId: true } });
    expect(rows).toEqual([
      { name: 'AOV/shot_AOV_Cryptomatte0001.exr', frame: 1, bytes: 901n, key: `frames/job-${job.number}/AOV/shot_AOV_Cryptomatte0001.exr`, taskId: task.id },
      { name: 'AOV/shot_AOV_Cryptomatte0002.exr', frame: 2, bytes: 902n, key: `frames/job-${job.number}/AOV/shot_AOV_Cryptomatte0002.exr`, taskId: task.id },
      { name: 'shot0001.png', frame: 1, bytes: 101n, key: `frames/job-${job.number}/shot0001.png`, taskId: task.id },
      { name: 'shot0002.png', frame: 2, bytes: 102n, key: `frames/job-${job.number}/shot0002.png`, taskId: task.id },
    ]);
    // O último contato é gravado no máximo a cada 5 s (0.8.1, `MACHINE_TOUCH_SECONDS`): o de 12 s não regrava o de 11 s.
    expect((await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).lastSeenAt).toEqual(at(11));

    // O painel: a tarefa diz 2 / 10, e o visor anda pelos dois PNGs (o EXR não tem imagem no navegador).
    const screen = await getJobDetail({ ...userCtx(db, admin, at(13)), storage: fakeStorage() }, { number: job.number });
    const group = screen?.framesView.groups.find((item) => item.label === 'Frames 1-10');
    expect(group).toMatchObject({ statusLabel: 'Rendering' });
    expect(group?.count).toBe('2 / 10 frames');
    // Todos os frames da task têm linha, os da fila também (15/10/2026).
    expect(group?.frames.map((row) => row.state)).toEqual(['done', 'done', 'rendering', 'queued', 'queued', 'queued', 'queued', 'queued', 'queued', 'queued']);
    expect(screen?.images.map((image) => image.name)).toEqual(['shot0001.png', 'shot0002.png']);
    expect(screen?.images.every((image) => image.url?.includes(`frames/job-${job.number}/`))).toBe(true);
    expect(screen?.active).toBe(true);
  });

  it('is idempotent: the same frame again changes nothing (no duplicate, no double count, the arrival time stays)', async () => {
    const { job, task, save } = await rendering();
    await save(1, at(11));
    await save(2, at(12));
    expect(await save(1, at(20))).toEqual({ ok: true, framesSaved: 2 });
    expect(await db.outputFile.count({ where: { jobId: job.id } })).toBe(4);
    expect((await db.outputFile.findFirstOrThrow({ where: { name: 'shot0001.png' } })).createdAt).toEqual(at(11));
    expect(await taskRow(task.id)).toMatchObject({ framesSaved: 2, framesDone: 2 });
    expect((await jobRow(job.id)).framesDone).toBe(2);
  });

  it('takes a late AOV of a frame already saved (it joins the frame, nothing else moves)', async () => {
    const { job, machine, task, save } = await rendering();
    await save(1);
    const late = { name: 'AOV/shot_diffuse_0001.exr', bytes: 50, key: `frames/job-${job.number}/AOV/shot_diffuse_0001.exr` };
    await frame(machineCtx(db, machine, at(30)), task.id, { frame: 1, files: [...frameFiles(job.number, 1), late] });
    expect(await db.outputFile.count({ where: { jobId: job.id, frame: 1 } })).toBe(3);
    expect((await taskRow(task.id)).framesSaved).toBe(1);
  });

  it('keeps the order: a frame that skips one is 409 FRAME_OUT_OF_ORDER, and nothing changes', async () => {
    const { job, task, save } = await rendering();
    await save(1);
    const skipped = await rejection(save(3));
    expect(skipped).toBeInstanceOf(ConflictError);
    expect(skipped).toMatchObject({ status: 409, reason: 'FRAME_OUT_OF_ORDER' });
    expect((skipped as Error).message).toBe('Frame 3 came before frame 2: the frames of a task are saved in order.');
    expect(await taskRow(task.id)).toMatchObject({ framesSaved: 1, framesDone: 1 });
    expect(await db.outputFile.count({ where: { jobId: job.id, frame: 3 } })).toBe(0);
  });

  it('refuses a frame of another task, a key that is not the one for the name (422), and a probe (409)', async () => {
    const { job, machine, task, save } = await rendering();
    expect(await rejection(save(11))).toBeInstanceOf(ValidationError);
    const forged = [{ name: 'shot0001.png', bytes: 1, key: 'frames/job-999/shot0001.png' }];
    expect(await rejection(frame(machineCtx(db, machine, at(12)), task.id, { frame: 1, files: forged }))).toBeInstanceOf(ValidationError);
    // O esquema: ao menos um arquivo, com a chave, e dentro da pasta do job.
    expect(await rejection(frame(machineCtx(db, machine, at(12)), task.id, { frame: 1, files: [] }))).toBeInstanceOf(ValidationError);
    expect(await rejection(frame(machineCtx(db, machine, at(12)), task.id, { frame: 1, files: [{ name: '../x.png', bytes: 1, key: 'k' }] }))).toBeInstanceOf(ValidationError);
    expect(await taskRow(task.id)).toMatchObject({ framesSaved: 0, framesDone: 0 });
    expect(await db.outputFile.count({ where: { jobId: job.id } })).toBe(0);

    await makeJob(userCtx(db, admin, at(13)), { name: 'Draft' });
    const reader = await makeMachine(db, 'READER');
    const probe = await claimAs(reader, at(14));
    expect(probe.kind).toBe('PROBE');
    expect(await rejection(frame(machineCtx(db, reader, at(15)), probe.id, { frame: 1, files: frameFiles(job.number, 1) }))).toMatchObject({ status: 409, reason: 'TASK_HAS_NO_FRAMES' });
  });

  it('answers 409 TASK_NOT_HELD to the wrong machine and after the task left the machine; nothing changes', async () => {
    const { job, task, save } = await rendering();
    const intruder = await makeMachine(db, 'INTRUDER');
    expect(await rejection(frame(machineCtx(db, intruder, at(12)), task.id, { frame: 1, files: frameFiles(job.number, 1) }))).toMatchObject({ status: 409, reason: 'TASK_NOT_HELD' });
    expect(await rejection(frame(machineCtx(db, intruder, at(12)), 'no-such-task', { frame: 1, files: frameFiles(job.number, 1) }))).toMatchObject({ status: 409, reason: 'TASK_NOT_HELD' });
    expect(await db.outputFile.count({ where: { jobId: job.id } })).toBe(0);

    await runJobAction(userCtx(db, admin, at(13)), { number: job.number, action: 'cancel' });
    expect(await rejection(save(1))).toMatchObject({ status: 409, reason: 'TASK_NOT_HELD' });
    expect(await taskRow(task.id)).toMatchObject({ status: 'CANCELED', framesSaved: 0 });
  });

  it('a stepped task saves its own frames (1-19x2: 1, 3, 5…)', async () => {
    const job = await makeJob(userCtx(db, admin, T0), { name: 'Stepped', frames: '1-19x2', chunkSize: 10, submit: true });
    await skipProbes(db);
    const machine = await makeMachine(db, 'STEP');
    const task = await claimAs(machine, at(1));
    await frame(machineCtx(db, machine, at(2)), task.id, { frame: 1, files: frameFiles(job.number, 1) });
    expect(await frame(machineCtx(db, machine, at(3)), task.id, { frame: 3, files: frameFiles(job.number, 3) })).toEqual({ ok: true, framesSaved: 2 });
    expect(await rejection(frame(machineCtx(db, machine, at(4)), task.id, { frame: 4, files: frameFiles(job.number, 4) }))).toBeInstanceOf(ValidationError);
  });

  it('the heartbeat never takes the count below the frames saved', async () => {
    const { job, machine, task, save } = await rendering();
    await save(1);
    await save(2);
    await save(3);
    expect(await heartbeat(machineCtx(db, machine, at(20)), { taskId: task.id, framesDone: 1 })).toMatchObject({ stop: false });
    expect(await taskRow(task.id)).toMatchObject({ framesDone: 3, framesSaved: 3 });
    await heartbeat(machineCtx(db, machine, at(21)), { taskId: task.id, framesDone: 5 });
    expect((await jobRow(job.id)).framesDone).toBe(5);
  });
});

// ─────────────────────────────── O fim, com frames já registrados ───────────────────────────────

describe('complete and yield after frames were saved', () => {
  it('complete takes the files again without duplicates, and the counts end right', async () => {
    const { job, machine, task, save } = await rendering('1-20');
    for (const f of [1, 2, 3, 4, 5]) await save(f);
    const all = Array.from({ length: 10 }, (_, i) => i + 1);
    await complete(machineCtx(db, machine, at(40)), task.id, { framesDone: 10, renderSeconds: 30, files: reportOf(job.number, all) });
    expect(await taskRow(task.id)).toMatchObject({ status: 'DONE', framesDone: 10, frameEnd: 10 });
    expect(await db.outputFile.count({ where: { jobId: job.id } })).toBe(20);
    expect(await jobRow(job.id)).toMatchObject({ framesDone: 10, tasksDone: 1, tasksTotal: 2 });
    // O que veio ao vivo guarda a hora em que chegou; o resto chegou no `complete`.
    expect((await db.outputFile.findFirstOrThrow({ where: { name: 'shot0001.png' } })).createdAt).toEqual(at(11));
    expect((await db.outputFile.findFirstOrThrow({ where: { name: 'shot0009.png' } })).createdAt).toEqual(at(40));

    // A outra tarefa, pelo agente de antes (sem a rota): igual a sempre.
    const old = await claimAs(machine, at(41));
    await complete(machineCtx(db, machine, at(50)), old.id, { framesDone: 10, renderSeconds: 30, files: reportOf(job.number, [11, 12, 13, 14, 15, 16, 17, 18, 19, 20]) });
    expect(await jobRow(job.id)).toMatchObject({ status: 'DONE', framesDone: 20, tasksDone: 2, tasksTotal: 2 });
    expect(await db.outputFile.count({ where: { jobId: job.id } })).toBe(40);
  });

  it('yield keeps at least the frames saved, even when the agent says fewer', async () => {
    const { job, machine, task, save } = await rendering();
    await makeJob(userCtx(db, admin, at(5)), { name: 'Urgent', frames: '1-10', priority: 90, submit: true });
    await skipProbes(db);
    expect(await requestYields(systemCtx(db, at(6)))).toHaveLength(1);
    for (const f of [1, 2, 3, 4]) await save(f);
    expect(await yieldTo(machineCtx(db, machine, at(20)), task.id, { framesDone: 2, renderSeconds: 40, files: reportOf(job.number, [1, 2]) })).toEqual({ ok: true, kept: 4, requeued: 6 });
    expect(await taskRow(task.id)).toMatchObject({ status: 'DONE', frameStart: 1, frameEnd: 4, frameCount: 4, framesDone: 4 });
    expect(await db.task.findFirstOrThrow({ where: { jobId: job.id, frameStart: 5 } })).toMatchObject({ status: 'QUEUED', frameEnd: 10, frameCount: 6 });
    expect(await db.outputFile.count({ where: { jobId: job.id } })).toBe(8);
    expect((await jobRow(job.id)).framesDone).toBe(4);
  });
});

// ─────────────────────────────── O corte ───────────────────────────────

describe('a task that leaves the machine unfinished is cut at the frames saved', () => {
  it('a failure: the saved frames stay DONE, the rest goes back with the failure; on the third, the rest is FAILED and "Retry failed" repeats only it', async () => {
    const { job, machine, task, save } = await rendering();
    for (const f of [1, 2, 3, 4, 5, 6]) await save(f);
    expect(await fail(machineCtx(db, machine, at(30)), task.id, { error: 'Commandline exited with code 2', framesDone: 6 })).toEqual({ ok: true, final: false });

    expect(await taskRow(task.id)).toMatchObject({ status: 'DONE', frameStart: 1, frameEnd: 6, frameCount: 6, framesDone: 6, framesSaved: 6, failures: 0, lastError: null, machineId: null });
    const rest = await db.task.findFirstOrThrow({ where: { jobId: job.id, frameStart: 7 } });
    expect(rest).toMatchObject({ status: 'QUEUED', frameEnd: 10, frameCount: 4, failures: 1, lastError: 'Commandline exited with code 2', framesSaved: 0, index: 4 });
    expect(await db.taskAttempt.findFirstOrThrow({ where: { taskId: task.id } })).toMatchObject({ outcome: 'FAILED', framesDone: 6, error: 'Commandline exited with code 2' });
    expect(await jobRow(job.id)).toMatchObject({ framesDone: 6, tasksDone: 1, tasksTotal: 4, tasksFailed: 0, status: 'RENDERING' });
    expect(await db.outputFile.count({ where: { jobId: job.id } })).toBe(12);
    const event = await db.jobEvent.findFirstOrThrow({ where: { jobId: job.id, kind: 'task.failed' } });
    expect(event.message).toBe('Frames 1-6 saved on LIVE; frames 7-10 failed (1 of 3): Commandline exited with code 2');

    // A falha é do resto: a máquina que falhou vai para a próxima tarefa, e outra pega o resto, no
    // lugar dos frames dele (antes de 21-30).
    expect(await db.taskAttempt.findMany({ where: { taskId: rest.id }, select: { machineId: true, outcome: true, framesDone: true } })).toEqual([{ machineId: machine.id, outcome: 'FAILED', framesDone: 0 }]);
    expect((await claimAs(machine, at(31))).frames).toMatchObject({ start: 11, end: 20 });
    const other = await makeMachine(db, 'OTHER');
    let held = await claimAs(other, at(32));
    expect(held).toMatchObject({ id: rest.id, frames: { start: 7, end: 10 } });
    await fail(machineCtx(db, other, at(33)), held.id, { error: 'again' });
    const third = await makeMachine(db, 'THIRD');
    held = await claimAs(third, at(34));
    expect(held.id).toBe(rest.id);
    expect(await fail(machineCtx(db, third, at(35)), held.id, { error: 'third' })).toEqual({ ok: true, final: true });
    expect(await taskRow(rest.id)).toMatchObject({ status: 'FAILED', failures: 3 });
    expect(await taskRow(task.id)).toMatchObject({ status: 'DONE', frameEnd: 6 });

    await runJobAction(userCtx(db, admin, at(40)), { number: job.number, action: 'retry' });
    expect(await taskRow(rest.id)).toMatchObject({ status: 'QUEUED', failures: 0, frameStart: 7, frameEnd: 10 });
    expect(await taskRow(task.id)).toMatchObject({ status: 'DONE', frameStart: 1, frameEnd: 6 });
  });

  it('a third failure after saving frames: the saved ones stay DONE and the rest is born FAILED', async () => {
    const { job, machine, task, save } = await rendering();
    await db.task.update({ where: { id: task.id }, data: { failures: 2 } });
    for (const f of [1, 2, 3]) await save(f);
    expect(await fail(machineCtx(db, machine, at(30)), task.id, { error: 'boom' })).toEqual({ ok: true, final: true });
    expect(await taskRow(task.id)).toMatchObject({ status: 'DONE', frameEnd: 3 });
    expect(await db.task.findFirstOrThrow({ where: { jobId: job.id, frameStart: 4 } })).toMatchObject({ status: 'FAILED', failures: 3, frameEnd: 10, finishedAt: at(30) });
    expect(await jobRow(job.id)).toMatchObject({ framesDone: 3, tasksFailed: 1 });
  });

  it('a failure after every frame was saved: the task is DONE, and no failure counts', async () => {
    const { job, machine, task, save } = await rendering('1-10');
    for (let f = 1; f <= 10; f += 1) await save(f);
    expect(await fail(machineCtx(db, machine, at(40)), task.id, { error: 'Commandline exited with code 1' })).toEqual({ ok: true, final: false });
    expect(await taskRow(task.id)).toMatchObject({ status: 'DONE', failures: 0, framesDone: 10, frameEnd: 10 });
    expect(await db.task.count({ where: { jobId: job.id, kind: 'RENDER' } })).toBe(1);
    expect(await jobRow(job.id)).toMatchObject({ status: 'DONE', framesDone: 10, tasksDone: 1 });
  });

  it('no frame saved: a failure sends the whole task back, as before', async () => {
    const { job, machine, task } = await rendering();
    await fail(machineCtx(db, machine, at(30)), task.id, { error: 'no luck' });
    expect(await taskRow(task.id)).toMatchObject({ status: 'QUEUED', frameEnd: 10, failures: 1, framesSaved: 0 });
    expect(await db.task.count({ where: { jobId: job.id, kind: 'RENDER' } })).toBe(3);
  });

  it('the machine that stops answering: the saved frames stay, the rest goes back as LOST (no failure)', async () => {
    const { job, task, save } = await rendering();
    for (const f of [1, 2, 3]) await save(f);
    expect(await reclaimLostTasks(systemCtx(db, at(400)))).toBe(1);
    expect(await taskRow(task.id)).toMatchObject({ status: 'DONE', frameEnd: 3, frameCount: 3, framesDone: 3 });
    expect(await db.task.findFirstOrThrow({ where: { jobId: job.id, frameStart: 4 } })).toMatchObject({ status: 'QUEUED', frameEnd: 10, failures: 0 });
    expect(await db.taskAttempt.findFirstOrThrow({ where: { taskId: task.id } })).toMatchObject({ outcome: 'LOST', framesDone: 3 });
    expect((await db.jobEvent.findFirstOrThrow({ where: { jobId: job.id, kind: 'task.lost' } })).message).toBe('Frames 1-3 saved on LIVE; frames 4-10 went back to the queue: LIVE stopped responding.');
    expect(await jobRow(job.id)).toMatchObject({ framesDone: 3, tasksDone: 1, tasksTotal: 4 });
  });

  it('the agent that restarts (asks again holding the task) and the one that stops (release) cut the same way', async () => {
    const { job, machine, task, save } = await rendering();
    await save(1);
    await save(2);
    const again = await claimAs(machine, at(20));
    expect(again).toMatchObject({ frames: { start: 3, end: 10 } });
    expect(await taskRow(task.id)).toMatchObject({ status: 'DONE', frameEnd: 2 });

    await frame(machineCtx(db, machine, at(21)), again.id, { frame: 3, files: frameFiles(job.number, 3) });
    await release(machineCtx(db, machine, at(22)), again.id, {});
    expect(await taskRow(again.id)).toMatchObject({ status: 'DONE', frameStart: 3, frameEnd: 3 });
    expect(await db.task.findFirstOrThrow({ where: { jobId: job.id, frameStart: 4 } })).toMatchObject({ status: 'QUEUED', frameEnd: 10 });
    expect((await jobRow(job.id)).framesDone).toBe(3);
  });

  it('every frame saved and then the machine vanishes: the task is DONE', async () => {
    const { job, task, save } = await rendering('1-10');
    for (let f = 1; f <= 10; f += 1) await save(f);
    await reclaimLostTasks(systemCtx(db, at(400)));
    expect(await taskRow(task.id)).toMatchObject({ status: 'DONE', framesDone: 10 });
    expect((await db.jobEvent.findFirstOrThrow({ where: { jobId: job.id, kind: 'task.lost' } })).message).toBe('Frames 1-10 were all saved before LIVE stopped responding; the task is done.');
    expect(await jobRow(job.id)).toMatchObject({ status: 'DONE', framesDone: 10 });
  });

  it('cancel does not cut: the task is CANCELED, and the frames that went up stay in the strip', async () => {
    const { job, task, save } = await rendering();
    await save(1);
    await runJobAction(userCtx(db, admin, at(20)), { number: job.number, action: 'cancel' });
    expect(await taskRow(task.id)).toMatchObject({ status: 'CANCELED', frameEnd: 10 });
    const screen = await getJobDetail({ ...userCtx(db, admin, at(21)), storage: fakeStorage() }, { number: job.number });
    expect(screen?.images.map((image) => image.name)).toEqual(['shot0001.png']);
  });
});

// ─────────────────────────────── A faixa ───────────────────────────────

describe('the frame strip', () => {
  it('shows every frame that arrived, in frame order (marco 8: the list has them all, the viewer walks them all)', async () => {
    const job = await makeJob(userCtx(db, admin, T0), { name: 'Long', frames: '1-60', chunkSize: 60, submit: true });
    await skipProbes(db);
    const machine = await makeMachine(db, 'LONG');
    const task = await claimAs(machine, at(1));
    for (let f = 1; f <= 60; f += 1) await frame(machineCtx(db, machine, at(10 + f)), task.id, { frame: f, files: frameFiles(job.number, f) });
    const screen = await getJobDetail({ ...userCtx(db, admin, at(80)), storage: fakeStorage() }, { number: job.number });
    expect(screen?.imageCount).toBe(60);
    expect(screen?.images.map((image) => image.frame)).toEqual(Array.from({ length: 60 }, (_, i) => i + 1));
  });
});
