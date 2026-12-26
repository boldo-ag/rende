/**
 * O LIMITE DE "NODE ERROR" (28/11/2026): a máquina que falha devolve o frame sem contar falha; o frame que dá isso em toda
 * máquina conta uma.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { claim, release } from '@/lib/agent/api';
import type { ClaimedTask } from '@/lib/agent/protocol';

import { at, machineCtx, makeJob, makeMachine, makeUser, openDb, resetDb, skipProbes, T0, userCtx, type TestMachine } from './support';

const db = openDb();
afterAll(() => db.$disconnect());
beforeEach(() => resetDb(db));

const DETAIL = 'GPU out of memory';

describe('the node error limit', () => {
  const setup = async (names: readonly string[]): Promise<TestMachine[]> => {
    const ana = await makeUser(db, 'ana@example.com', 'ARTIST');
    await makeJob(userCtx(db, ana, T0), { frames: '1-1', submit: true });
    await skipProbes(db);
    return Promise.all(names.map((name) => makeMachine(db, name, { os: 'linux' })));
  };
  const nodeError = async (machine: TestMachine, minute: number) => {
    const { task } = await claim(machineCtx(db, machine, at(minute)), {});
    const { id } = task as ClaimedTask;
    await release(machineCtx(db, machine, at(minute + 1)), id, { reason: 'node-error', detail: DETAIL });
    return db.task.findUniqueOrThrow({ where: { id }, select: { status: true, failures: true, lastError: true } });
  };

  it('counts a failure on the 3rd in a row, on 2 machines, and then starts over', async () => {
    const [a, b] = (await setup(['TOWER-A', 'TOWER-B'])) as [TestMachine, TestMachine];
    expect(await nodeError(a, 1)).toMatchObject({ status: 'QUEUED', failures: 0 });
    expect(await nodeError(b, 10)).toMatchObject({ status: 'QUEUED', failures: 0 });
    const third = await nodeError(a, 20);
    expect(third).toMatchObject({ status: 'QUEUED', failures: 1 });
    expect(third.lastError).toContain(`3 times in a row, on 2 machines, so it counts as a failure: ${DETAIL}`);
    expect(await nodeError(b, 30)).toMatchObject({ failures: 1 });
  });

  it('a single machine only fails the frame on the 6th in a row', async () => {
    const [a] = (await setup(['TOWER-A'])) as [TestMachine];
    for (let i = 1; i <= 6; i += 1) expect((await nodeError(a, 10 * i)).failures).toBe(i === 6 ? 1 : 0);
  });
});
