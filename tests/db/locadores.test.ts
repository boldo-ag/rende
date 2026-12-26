/**
 * O MARCO 7 NO BANCO DE VERDADE (locadores e o relatório, notas internas):
 *
 *   - a fila: job da empresa só em máquina com "Acme available"; job pessoal só nas máquinas do dono;
 *     a torre da empresa nunca pega job pessoal; a prioridade manda entre os dois; as placas na tentativa;
 *   - para quem: quem não tem máquina só manda Acme; quem tem e é da empresa escolhe; o locador de fora
 *     só manda pessoal; o "Render again" mantém; o "Not Acme work";
 *   - quem vê: o job pessoal escondido dos outros; o locador de fora só com o que é dele;
 *   - os switches: quem pode o quê, o registro, e desligar pedindo para ceder no fim do frame;
 *   - o relatório: as horas, o que a empresa paga, a auditoria, o que cada um vê, o CSV.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { claim, complete } from '@/lib/agent/api';
import type { Ctx } from '@/lib/ctx';
import { ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { createJob, markNotCompanyWork, renderAgain, runJobAction } from '@/lib/jobs/commands';
import { sendDraft } from '@/lib/jobs/draft';
import { getJobDetail, listJobs } from '@/lib/jobs/read';
import { setMachineLessor, setMachineSwitch } from '@/lib/machines/commands';
import { listMachines } from '@/lib/machines/read';
import { machineReport, reportCsv } from '@/lib/reports/machines';

import { at, machineCtx, makeMachine, makeUser, openDb, probeJson, resetDb, skipProbes, T0, type TestMachine, type UserActor } from './support';

const db = openDb();

let admin: UserActor;
let ana: UserActor;
let luiz: UserActor;
let outside: UserActor;
let tower: TestMachine;
let luizBox: TestMachine;

beforeEach(async () => {
  await resetDb(db);
  admin = await makeUser(db, 'admin@example.com', 'ADMIN');
  ana = await makeUser(db, 'ana@example.com', 'ARTIST');
  luiz = await makeUser(db, 'luiz@example.com', 'ARTIST');
  outside = await makeUser(db, 'joao@elsewhere.example', 'LESSOR');
  tower = await makeMachine(db, 'TOWER-01');
  luizBox = await makeMachine(db, 'LUIZ-1');
  await db.machine.update({ where: { id: luizBox.id }, data: { ownerId: luiz.id, gpuHourRate: 1.5, gpuCount: 2, renderLanes: 2 } });
  await db.machine.update({ where: { id: tower.id }, data: { gpuCount: 2, renderLanes: 2 } });
});

afterAll(async () => {
  await db.$disconnect();
});

const ctxOf = (user: UserActor, now = T0): Ctx => ({ db, user, now });

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

/** Um job mandado, com frames digitados e o probe pulado. */
async function sentJob(owner: UserActor, input: { billing?: 'COMPANY' | 'PERSONAL'; priority?: number; frames?: string } = {}) {
  const job = await createJob(ctxOf(owner), { name: `Job of ${owner.email}`, sceneFile: 'scene.c4d', frames: input.frames ?? '1-10', chunkSize: 10, priority: input.priority ?? 50, submit: true, billing: input.billing ?? null });
  await skipProbes(db);
  return job;
}

async function claimOn(machine: TestMachine, now = T0, lane = 0) {
  return (await claim(machineCtx(db, machine, now), { lane })).task;
}

describe('the queue', () => {
  it('a personal job runs only on its owner\'s machines, and a company tower never takes it', async () => {
    const personal = await sentJob(luiz, { billing: 'PERSONAL' });
    expect(await claimOn(tower)).toBeNull();
    expect((await claimOn(luizBox))?.job.number).toBe(personal.number);
  });

  it('a company job skips a rented machine with "Acme available" off', async () => {
    const company = await sentJob(ana);
    await db.machine.update({ where: { id: luizBox.id }, data: { companyAvailable: false } });
    expect(await claimOn(luizBox)).toBeNull();
    await db.machine.update({ where: { id: luizBox.id }, data: { companyAvailable: true } });
    expect((await claimOn(luizBox))?.job.number).toBe(company.number);
  });

  it('on a rented machine, priority decides between the lessor\'s job and Acme\'s', async () => {
    const personal = await sentJob(luiz, { billing: 'PERSONAL', priority: 40 });
    const company = await sentJob(ana, { priority: 60 });
    expect((await claimOn(luizBox, T0, 0))?.job.number).toBe(company.number);
    expect((await claimOn(luizBox, T0, 1))?.job.number).toBe(personal.number);
  });

  it('records the GPUs of the lane on the attempt (2 GPUs, 2 lanes: 1 each)', async () => {
    await sentJob(ana);
    await claimOn(tower);
    expect((await db.taskAttempt.findFirstOrThrow({ where: { machineId: tower.id, slot: 'RENDER' } })).gpus).toBe(1);
  });
});

describe('who a job is for', () => {
  it('without machines: Acme only', async () => {
    expect((await sentJob(ana)).id).toBeTruthy();
    expect(await rejection(sentJob(ana, { billing: 'PERSONAL' }))).toBeInstanceOf(ForbiddenError);
  });

  it('a company person with machines must choose when sending the draft', async () => {
    const draft = await createJob(ctxOf(luiz), { name: 'D', sceneFile: 'D.c4d' });
    await db.job.update({ where: { id: draft.id }, data: { probe: probeJson(1, 10), probeAt: T0 } });
    const form = { number: draft.number, name: 'D', chunkSize: 10, priority: 50 };
    expect(await rejection(sendDraft(ctxOf(luiz), form))).toBeInstanceOf(ValidationError);
    await sendDraft(ctxOf(luiz), { ...form, billing: 'PERSONAL' });
    expect((await db.job.findUniqueOrThrow({ where: { id: draft.id } })).billing).toBe('PERSONAL');
  });

  it('an outside lessor sends personal jobs only', async () => {
    await db.machine.update({ where: { id: luizBox.id }, data: { ownerId: outside.id } });
    const job = await createJob(ctxOf(outside), { name: 'Mine', sceneFile: 'm.c4d', frames: '1-5', submit: true });
    expect((await db.job.findUniqueOrThrow({ where: { id: job.id } })).billing).toBe('PERSONAL');
    expect(await rejection(createJob(ctxOf(outside), { name: 'B', sceneFile: 'b.c4d', billing: 'COMPANY' }))).toBeInstanceOf(ForbiddenError);
  });

  it('Render again keeps it; nobody else can render someone\'s personal job again', async () => {
    const personal = await sentJob(luiz, { billing: 'PERSONAL' });
    await db.job.update({ where: { id: personal.id }, data: { sceneKey: 'file:/tmp/x.c4d' } });
    const again = await renderAgain(ctxOf(luiz), { number: personal.number });
    expect((await db.job.findUniqueOrThrow({ where: { id: again.id } })).billing).toBe('PERSONAL');
    expect(await rejection(renderAgain(ctxOf(ana), { number: personal.number }))).toBeInstanceOf(NotFoundError);
  });

  it('Not Acme work: only an admin, only a job of someone who rents machines', async () => {
    const luizJob = await sentJob(luiz, { billing: 'COMPANY' });
    const anaJob = await sentJob(ana);
    expect(await rejection(markNotCompanyWork(ctxOf(luiz), { number: luizJob.number }))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(markNotCompanyWork(ctxOf(admin), { number: anaJob.number }))).toMatchObject({ reason: 'OWNER_HAS_NO_MACHINES' });
    await markNotCompanyWork(ctxOf(admin), { number: luizJob.number });
    expect((await db.job.findUniqueOrThrow({ where: { id: luizJob.id } })).billing).toBe('PERSONAL');
    expect(await db.jobEvent.count({ where: { jobId: luizJob.id, kind: 'job.billing' } })).toBe(1);
  });
});

describe('who sees what', () => {
  it('a personal job: its owner and the admins only', async () => {
    const personal = await sentJob(luiz, { billing: 'PERSONAL' });
    const company = await sentJob(ana);
    expect((await listJobs(ctxOf(ana))).rows.map((row) => row.number)).toEqual([company.number]);
    expect((await listJobs(ctxOf(luiz))).rows.map((row) => row.number)).toEqual([company.number, personal.number]);
    expect((await listJobs(ctxOf(admin))).rows).toHaveLength(2);
    expect(await getJobDetail(ctxOf(ana), { number: personal.number })).toBeNull();
    expect((await getJobDetail(ctxOf(luiz), { number: personal.number }))?.personal).toBe(true);
  });

  it('an outside lessor sees only their jobs and machines; others see "Personal job" on the machine', async () => {
    await db.machine.update({ where: { id: luizBox.id }, data: { ownerId: outside.id } });
    const company = await sentJob(ana);
    const mine = await createJob(ctxOf(outside), { name: 'Mine', sceneFile: 'm.c4d', frames: '1-5', priority: 70, submit: true });
    await skipProbes(db);
    expect((await listJobs(ctxOf(outside))).rows.map((row) => row.number)).toEqual([mine.number]);
    expect(await getJobDetail(ctxOf(outside), { number: company.number })).toBeNull();
    expect((await listMachines(ctxOf(outside))).rows.map((row) => row.name)).toEqual(['LUIZ-1']);
    await claimOn(luizBox);
    const row = (await listMachines(ctxOf(ana))).rows.find((machine) => machine.name === 'LUIZ-1');
    expect(row?.doing).toEqual({ jobNumber: null, label: 'Personal job' });
  });
});

describe('the switches', () => {
  it('the owner switches both; an admin turns "Acme available" off but not on; an artist touches nothing', async () => {
    await setMachineSwitch(ctxOf(luiz), { machineId: luizBox.id, switch: 'companyAvailable', value: false });
    expect(await rejection(setMachineSwitch(ctxOf(admin), { machineId: luizBox.id, switch: 'companyAvailable', value: true }))).toBeInstanceOf(ForbiddenError);
    await setMachineSwitch(ctxOf(luiz), { machineId: luizBox.id, switch: 'companyAvailable', value: true });
    await setMachineSwitch(ctxOf(admin), { machineId: luizBox.id, switch: 'companyAvailable', value: false });
    await setMachineSwitch(ctxOf(admin), { machineId: luizBox.id, switch: 'takesJobs', value: false });
    expect(await rejection(setMachineSwitch(ctxOf(ana), { machineId: luizBox.id, switch: 'takesJobs', value: true }))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(setMachineSwitch(ctxOf(admin), { machineId: tower.id, switch: 'companyAvailable', value: false }))).toBeInstanceOf(ForbiddenError);
    const log = await db.machineSwitch.findMany({ where: { machineId: luizBox.id }, orderBy: { createdAt: 'asc' }, include: { actor: true } });
    expect(log.map((entry) => [entry.switch, entry.value, entry.actor?.email])).toEqual([
      ['companyAvailable', false, 'luiz@example.com'],
      ['companyAvailable', true, 'luiz@example.com'],
      ['companyAvailable', false, 'admin@example.com'],
      ['takesJobs', false, 'admin@example.com'],
    ]);
  });

  it('switching off stops at the end of the frame: "Acme available" only the Acme render, "Takes jobs" all', async () => {
    await sentJob(ana, { priority: 60 });
    await sentJob(luiz, { billing: 'PERSONAL', priority: 40 });
    await claimOn(luizBox, T0, 0);
    await claimOn(luizBox, T0, 1);
    const result = await setMachineSwitch(ctxOf(luiz), { machineId: luizBox.id, switch: 'companyAvailable', value: false });
    expect(result.stopping).toBe(1);
    const yielding = await db.task.findMany({ where: { machineId: luizBox.id, yieldRequestedAt: { not: null } }, select: { job: { select: { billing: true } } } });
    expect(yielding.map((task) => task.job.billing)).toEqual(['COMPANY']);
    expect((await setMachineSwitch(ctxOf(luiz), { machineId: luizBox.id, switch: 'takesJobs', value: false })).stopping).toBe(1);
    expect(await db.task.count({ where: { machineId: luizBox.id, yieldRequestedAt: { not: null } } })).toBe(2);
  });

  it('only an admin says who rents a machine and for how much', async () => {
    expect(await rejection(setMachineLessor(ctxOf(luiz), { machineId: tower.id, ownerId: luiz.id, gpuHourRate: 9 }))).toBeInstanceOf(ForbiddenError);
    await setMachineLessor(ctxOf(admin), { machineId: luizBox.id, ownerId: null, gpuHourRate: null });
    expect(await db.machine.findUniqueOrThrow({ where: { id: luizBox.id } })).toMatchObject({ ownerId: null, gpuHourRate: null, companyAvailable: true });
  });
});

describe('the report', () => {
  /** Uma tarefa pega em `from` e terminada em `to` (segundos depois de T0), com os frames. */
  async function rendered(machine: TestMachine, lane: number, from: number, to: number) {
    const task = await claimOn(machine, at(from), lane);
    if (task === null) throw new Error('no task');
    await complete(machineCtx(db, machine, at(to)), task.id, { framesDone: task.frames?.count ?? 0, renderSeconds: to - from, files: [] });
    return task;
  }

  it('hours on the clock, GPU hours by lane, Acme and personal apart, and what Acme pays', async () => {
    await sentJob(ana, { priority: 60 });
    await sentJob(luiz, { billing: 'PERSONAL', priority: 40 });
    // As duas pistas do Luiz ao mesmo tempo, 1 h cada: a da empresa e a dele.
    await rendered(luizBox, 0, 0, 3600);
    await rendered(luizBox, 1, 0, 3600);
    const report = await machineReport({ db, user: admin, now: at(7200) }, { month: '2026-10' });
    const row = report.machines.find((machine) => machine.machine.name === 'LUIZ-1');
    expect(row).toMatchObject({ renderHours: 1, gpuHours: 2, companyGpuHours: 1, personalGpuHours: 1, frames: 20, jobs: 2, paidGpuHours: 1, amount: 1.5 });
    expect(report.lessors).toEqual([{ ownerId: luiz.id, ownerName: 'luiz', machines: 1, paidGpuHours: 1, amount: 1.5 }]);
    const audit = report.jobs.filter((line) => line.machine.ownerId !== null && line.job.billing === 'COMPANY');
    expect(audit.map((line) => [line.job.number, line.sentByLessor, line.amount])).toEqual([[1, false, 1.5]]);
  });

  it('a lessor sees their machines with the same numbers; an artist sees nothing', async () => {
    await sentJob(ana);
    await rendered(luizBox, 0, 0, 1800);
    const forLuiz = await machineReport({ db, user: luiz, now: at(7200) }, { month: '2026-10' });
    expect(forLuiz.machines.map((machine) => machine.machine.name)).toEqual(['LUIZ-1']);
    expect(forLuiz.machines[0]?.paidGpuHours).toBe(0.5);
    expect((await machineReport({ db, user: ana, now: at(7200) }, {})).machines).toEqual([]);
  });

  it('failed attempts do not pay; the CSV has a line per machine and job', async () => {
    await sentJob(ana);
    const task = await claimOn(luizBox);
    await db.taskAttempt.updateMany({ where: { taskId: task?.id ?? '' }, data: { outcome: 'FAILED', finishedAt: at(3600) } });
    const report = await machineReport({ db, user: admin, now: at(7200) }, { month: '2026-10' });
    expect(report.machines.find((machine) => machine.machine.name === 'LUIZ-1')).toMatchObject({ gpuHours: 1, paidGpuHours: 0, amount: 0 });
    const csv = reportCsv(report);
    expect(csv.startsWith('﻿Month;Machine;Lessor;Job;')).toBe(true);
    expect(csv).toContain('2026-10;LUIZ-1;luiz;#1;Job of ana@example.com;ana;Acme;1,00;1,00;0;0,00;1,5000;0,00;');
  });

  it('cuts an attempt at the turn of the month (São Paulo time)', async () => {
    await sentJob(ana);
    // T0 é 12/10 12:00 UTC; uma tarefa de 31/10 23:30 a 01/11 00:30 em São Paulo.
    const start = (Date.UTC(2026, 10, 1, 2, 30) - T0.getTime()) / 1000;
    await rendered(luizBox, 0, start, start + 3600);
    const october = await machineReport({ db, user: admin, now: at(start + 7200) }, { month: '2026-10' });
    const november = await machineReport({ db, user: admin, now: at(start + 7200) }, { month: '2026-11' });
    expect(october.machines.find((machine) => machine.machine.name === 'LUIZ-1')?.renderHours).toBe(0.5);
    expect(november.machines.find((machine) => machine.machine.name === 'LUIZ-1')?.renderHours).toBe(0.5);
    expect(november.machines.find((machine) => machine.machine.name === 'LUIZ-1')?.frames).toBe(10);
  });
});

describe('the done job still runs the rest of the queue rules', () => {
  it('pausing a personal job works like any job', async () => {
    const personal = await sentJob(luiz, { billing: 'PERSONAL' });
    await runJobAction(ctxOf(luiz), { number: personal.number, action: 'pause' });
    expect(await claimOn(luizBox)).toBeNull();
  });
});
