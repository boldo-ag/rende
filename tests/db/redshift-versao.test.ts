/**
 * UM JOB, UM REDSHIFT (13/11/2026, no banco de verdade): o metal da Lagoon SH013 (#390) piscou entre o
 * Redshift 2026.7 da VM e o 2026.9 das torres. A máquina diz a versão (`hello`, `claim`, `complete`); o
 * primeiro frame de uma máquina de versão sabida prende o job nela; as outras versões não pegam frame dele.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { claim, complete, hello } from '@/lib/agent/api';
import type { ClaimedTask } from '@/lib/agent/protocol';

import { machineCtx, makeJob, makeMachine, makeUser, openDb, resetDb, skipProbes, T0, userCtx, type TestMachine, type UserActor } from './support';

const db = openDb();
let admin: UserActor;

beforeEach(async () => {
  await resetDb(db);
  admin = await makeUser(db, 'leo@example.com', 'ADMIN');
});

afterAll(async () => {
  await db.$disconnect();
});

async function machine(name: string, redshiftVersion?: string): Promise<TestMachine> {
  const made = await makeMachine(db, name, { os: 'windows' });
  await hello(machineCtx(db, made), { os: 'windows', hostname: name.toLowerCase(), agentVersion: '0.19.0', gpuCount: 1, ...(redshiftVersion === undefined ? {} : { redshiftVersion }) });
  return made;
}

async function sentJob(name: string, frames = '1-4') {
  const job = await makeJob(userCtx(db, admin, T0), { name, frames, chunkSize: 1, submit: true });
  await skipProbes(db);
  return job;
}

async function claimOn(who: TestMachine, body: Record<string, unknown> = {}): Promise<ClaimedTask | null> {
  return (await claim(machineCtx(db, who), body)).task;
}

const versionOf = async (id: string) => (await db.machine.findUniqueOrThrow({ where: { id }, select: { redshiftVersion: true } })).redshiftVersion;

describe('one Redshift per job', () => {
  it('the first frame pins the job, and a machine with another Redshift does not take its frames', async () => {
    const tower = await machine('TOWER-01', '2026.9.0');
    const vm = await machine('CLOUD-04', '2026.7.0');
    const old = await machine('OLD-AGENT');
    const job = await sentJob('Lagoon_SH013');

    expect((await claimOn(tower))?.job.number).toBe(job.number);
    expect((await db.job.findUniqueOrThrow({ where: { id: job.id }, select: { redshiftVersion: true } })).redshiftVersion).toBe('2026.9.0');
    // A VM do 2026.7 não pega frame dele…
    expect(await claimOn(vm)).toBeNull();
    // …e o agente de antes (versão não sabida) pega, como sempre.
    expect((await claimOn(old))?.job.number).toBe(job.number);

    // Um job novo, sem versão: a VM pega e o prende no 2026.7; a torre não pega frame dele.
    const other = await sentJob('Cedar_SH01');
    expect((await claimOn(vm))?.job.number).toBe(other.number);
    expect((await db.job.findUniqueOrThrow({ where: { id: other.id }, select: { redshiftVersion: true } })).redshiftVersion).toBe('2026.7.0');
    const next = await claimOn(tower);
    expect(next?.job.number).toBe(job.number);
  });

  it('the agent says the version in the claim and with the task timings', async () => {
    const tower = await machine('TOWER-02');
    expect(await versionOf(tower.id)).toBeNull();
    await sentJob('Job A', '1-2');
    const task = await claimOn(tower, { redshiftVersion: '2026.9.0' });
    expect(await versionOf(tower.id)).toBe('2026.9.0');
    // Atualizou o Redshift: o console do render diz, e a máquina passa a ser dessa versão.
    await complete(machineCtx(db, tower), task?.id ?? '', { framesDone: 1, renderSeconds: 60, timings: { redshiftLog: 'Info', startupSeconds: 8, frames: [], redshiftVersion: '2026.10.0' } });
    expect(await versionOf(tower.id)).toBe('2026.10.0');
    // O hello do agente de antes (sem a versão) não apaga o que se sabia.
    await hello(machineCtx(db, tower), { os: 'windows', hostname: 'tower-02', agentVersion: '0.18.0', gpuCount: 1 });
    expect(await versionOf(tower.id)).toBe('2026.10.0');
  });
});
