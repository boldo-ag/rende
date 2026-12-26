/**
 * AS MÁQUINAS no banco de verdade: criar com token, o token que abre a API do agente (pelo hash),
 * o token novo que derruba o anterior, ligar e desligar, e a leitura da tela (`npm run test:db`).
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { claim } from '@/lib/agent/api';
import { authenticateMachine } from '@/lib/agent/auth';
import { hashMachineToken } from '@/lib/agent/token';
import { ConflictError, ForbiddenError, UnauthorizedError } from '@/lib/errors';
import { createMachine, issueMachineToken, setMachineEnabled } from '@/lib/machines/commands';
import { listMachines } from '@/lib/machines/read';
import { listJobs } from '@/lib/jobs/read';

import { at, machineCtx, makeJob, makeUser, openDb, resetDb, skipProbes, systemCtx, T0, userCtx, type UserActor } from './support';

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

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

describe('machines and their tokens', () => {
  it('creates a machine with a token that only exists in the reply; the database keeps the hash', async () => {
    const created = await createMachine(userCtx(db, admin), { name: 'TOWER-01', kind: 'TOWER' });
    expect(created.machine).toMatchObject({ name: 'TOWER-01', kind: 'TOWER' });
    const rows = await db.machineToken.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ hash: hashMachineToken(created.token), prefix: created.token.slice(0, 12), revokedAt: null });
    expect(JSON.stringify(rows)).not.toContain(created.token.slice(12));

    const actor = await authenticateMachine(db, `Bearer ${created.token}`, at(1));
    expect(actor).toEqual({ kind: 'machine', id: created.machine.id, name: 'TOWER-01' });
    expect((await db.machineToken.findFirstOrThrow()).lastUsedAt).toEqual(at(1));
  });

  it('refuses a second machine with the same name, whatever the case, and keeps machines for admins', async () => {
    await createMachine(userCtx(db, admin), { name: 'TOWER-01', kind: 'TOWER' });
    expect(await rejection(createMachine(userCtx(db, admin), { name: 'tower-01', kind: 'MAC' }))).toBeInstanceOf(ConflictError);
    expect(await rejection(createMachine(userCtx(db, ana), { name: 'OTHER', kind: 'TOWER' }))).toBeInstanceOf(ForbiddenError);
    expect(await db.machine.count()).toBe(1);
  });

  it('stops the old token when a new one is issued, and refuses an expired one', async () => {
    const created = await createMachine(systemCtx(db, T0), { name: 'VM-01', kind: 'CLOUD' });
    const fresh = await issueMachineToken(userCtx(db, admin, at(5)), { machineId: created.machine.id, expiresAt: '2026-10-12T13:00:00Z' });
    expect(await rejection(authenticateMachine(db, `Bearer ${created.token}`, at(6)))).toMatchObject({ message: 'This machine token was revoked.' });
    expect(await authenticateMachine(db, `Bearer ${fresh.token}`, at(6))).toMatchObject({ name: 'VM-01' });
    expect(await rejection(authenticateMachine(db, `Bearer ${fresh.token}`, at(3600)))).toBeInstanceOf(UnauthorizedError);
  });

  it('turns a machine off: it gets no new task', async () => {
    const created = await createMachine(userCtx(db, admin), { name: 'OFF-LATER', kind: 'TOWER' });
    await makeJob(userCtx(db, admin), { frames: '1-10', submit: true });
    expect(await setMachineEnabled(userCtx(db, admin), { machineId: created.machine.id, enabled: false })).toEqual({ id: created.machine.id, enabled: false });
    const machine = { id: created.machine.id, name: created.machine.name };
    expect((await claim(machineCtx(db, machine, at(1)), {})).task).toBeNull();
    await setMachineEnabled(userCtx(db, admin), { machineId: created.machine.id, enabled: true });
    expect((await claim(machineCtx(db, machine, at(2)), {})).task).not.toBeNull();
    expect(await rejection(setMachineEnabled(userCtx(db, ana), { machineId: created.machine.id, enabled: false }))).toBeInstanceOf(ForbiddenError);
  });
});

describe('what the screens read', () => {
  it('shows each machine with its derived status and what it is doing', async () => {
    const busy = await createMachine(userCtx(db, admin), { name: 'BUSY', kind: 'TOWER' });
    await createMachine(userCtx(db, admin), { name: 'NEVER-SEEN', kind: 'MAC' });
    const job = await makeJob(userCtx(db, admin), { frames: '1-10', submit: true });
    await claim(machineCtx(db, { id: busy.machine.id, name: 'BUSY' }, at(1)), {});

    const view = await listMachines(userCtx(db, ana, at(30)));
    expect(view.canManage).toBe(false);
    expect(view.rows.map((row) => [row.name, row.statusLabel, row.doing?.label ?? null])).toEqual([
      ['BUSY', 'Rendering', `#${job.number} · reading the scene`],
      ['NEVER-SEEN', 'Offline', null],
    ]);
    expect((await listMachines(userCtx(db, admin, at(400)))).rows[0]).toMatchObject({ name: 'BUSY', statusLabel: 'Offline' });
  });

  it('lists the jobs with their progress and the machines on them', async () => {
    const machine = await createMachine(userCtx(db, admin), { name: 'M', kind: 'TOWER' });
    await makeJob(userCtx(db, ana), { name: 'Shot 1', frames: '1-240', submit: true });
    await claim(machineCtx(db, { id: machine.machine.id, name: 'M' }, at(1)), {});
    const list = await listJobs(userCtx(db, admin, at(60)));
    expect(list.active).toBe(true);
    // Lendo a cena não conta (16/10/2026): a coluna diz quantas máquinas e placas renderizam.
    expect(list.rows).toMatchObject([{ number: 1, name: 'Shot 1', owner: 'ana', statusLabel: 'Queued', progressLabel: '0 / 240 frames', priority: 50, working: null, submitted: '1 min ago' }]);
    await skipProbes(db);
    await claim(machineCtx(db, { id: machine.machine.id, name: 'M' }, at(2)), {});
    expect((await listJobs(userCtx(db, admin, at(60)))).rows[0]?.working).toEqual({ short: '1 · 1 GPU', long: '1 machine · 1 GPU' });
  });
});
