/** Sem o Drive (22/12/2026, etapa 8a, `npm run test:db`): o job pronto não entra na fila de entrega, e a página não oferece. */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { queueDeliveryOnDone } from '@/lib/delivery/enqueue';
import { getJobDetail } from '@/lib/jobs/read';

import { makeJob, makeUser, openDb, resetDb, systemCtx, T0, userCtx } from './support';

const db = openDb();
beforeEach(() => resetDb(db));
afterEach(() => vi.unstubAllEnvs());
afterAll(() => db.$disconnect());

describe('a farm without Google Drive', () => {
  it('a job that ends waits for no delivery, and the page has no "Deliver"', async () => {
    const admin = await makeUser(db, 'admin@example.com', 'ADMIN');
    const job = await makeJob(userCtx(db, admin), { frames: '1' });
    await db.job.update({ where: { id: job.id }, data: { status: 'DONE' } });
    const task = await db.task.findFirstOrThrow({ where: { jobId: job.id, kind: 'PROBE' } });
    await db.outputFile.create({ data: { jobId: job.id, taskId: task.id, name: 'a0001.png', bytes: 10, frame: 1, key: 'saidas/x/a0001.png', createdAt: T0 } });
    vi.stubEnv('DRIVE_ROOT_FOLDER_ID', '');
    await queueDeliveryOnDone(systemCtx(db, T0), job.id);
    expect(await db.delivery.count()).toBe(0);
    expect((await getJobDetail(userCtx(db, admin), { number: job.number }))?.actions.deliver).toBeNull();
    vi.stubEnv('DRIVE_ROOT_FOLDER_ID', 'pasta');
    expect((await getJobDetail(userCtx(db, admin), { number: job.number }))?.actions.deliver).not.toBeNull();
    await queueDeliveryOnDone(systemCtx(db, T0), job.id);
    expect(await db.delivery.count()).toBe(1);
  });
});
