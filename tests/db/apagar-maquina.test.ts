/**
 * APAGAR MÁQUINA (14/10/2026): só admin; nunca com tarefa rodando; a que nunca renderizou some de
 * verdade; a que tem histórico só sai da tela (tokens revogados, horas no relatório); "Add machine" com
 * o mesmo nome a traz de volta.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { claim, complete } from '@/lib/agent/api';
import type { Ctx } from '@/lib/ctx';
import { ForbiddenError } from '@/lib/errors';
import { createJob } from '@/lib/jobs/commands';
import { createMachine, removeMachine } from '@/lib/machines/commands';
import { listMachines } from '@/lib/machines/read';
import { machineReport } from '@/lib/reports/machines';

import { at, machineCtx, makeUser, openDb, resetDb, skipProbes, T0, type UserActor } from './support';

const db = openDb();
let admin: UserActor;
let ana: UserActor;

beforeEach(async () => {
  await resetDb(db);
  admin = await makeUser(db, 'admin@example.com', 'ADMIN');
  ana = await makeUser(db, 'ana@example.com', 'ARTIST');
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

describe('deleting a machine', () => {
  it('only an admin; a machine that never rendered goes for good', async () => {
    const { machine } = await createMachine(ctxOf(admin), { name: 'NEW-ONE', kind: 'TOWER' });
    expect(await rejection(removeMachine(ctxOf(ana), { machineId: machine.id }))).toBeInstanceOf(ForbiddenError);
    expect(await removeMachine(ctxOf(admin), { machineId: machine.id })).toEqual({ id: machine.id, removed: 'deleted' });
    expect(await db.machine.count()).toBe(0);
  });

  it('not while it works; with history it leaves the list, keeps its hours and comes back by name', async () => {
    const { machine } = await createMachine(ctxOf(admin), { name: 'TOWER-01', kind: 'TOWER' });
    await createJob(ctxOf(ana), { name: 'J', sceneFile: 'j.c4d', frames: '1-10', submit: true });
    await skipProbes(db);
    const agent = { id: machine.id, name: machine.name };
    const task = (await claim(machineCtx(db, agent, T0), {})).task;
    expect(await rejection(removeMachine(ctxOf(admin), { machineId: machine.id }))).toMatchObject({ reason: 'MACHINE_BUSY' });
    await complete(machineCtx(db, agent, at(3600)), task?.id ?? '', { framesDone: 10, renderSeconds: 3600, files: [] });

    expect(await removeMachine(ctxOf(admin), { machineId: machine.id })).toEqual({ id: machine.id, removed: 'archived' });
    expect((await listMachines(ctxOf(admin))).rows).toEqual([]);
    expect(await db.machineToken.count({ where: { machineId: machine.id, revokedAt: null } })).toBe(0);
    const report = await machineReport({ db, user: admin, now: at(7200) }, { month: '2026-10' });
    expect(report.machines.map((row) => [row.machine.name, row.machine.removed, row.renderHours])).toEqual([['TOWER-01', true, 1]]);
    expect((await machineReport({ db, user: admin, now: at(40 * 86400) }, { month: '2026-11' })).machines).toEqual([]);

    const back = await createMachine(ctxOf(admin), { name: 'tower-01', kind: 'TOWER' });
    expect(back.machine.id).toBe(machine.id);
    expect((await listMachines(ctxOf(admin))).rows.map((row) => [row.name, row.enabled])).toEqual([['TOWER-01', true]]);
    expect(await db.machineToken.count({ where: { machineId: machine.id, revokedAt: null } })).toBe(1);
  });
});
