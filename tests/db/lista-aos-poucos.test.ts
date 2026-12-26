/**
 * A LISTA DE JOBS AOS POUCOS (13/11/2026, `listJobs`): os não terminados sempre, os terminados de 50 em 50
 * ("Load more"), a busca no servidor em todos os jobs (antes só nos 200 que a tela tinha) e o "Only mine".
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import type { Ctx } from '@/lib/ctx';
import { listJobs } from '@/lib/jobs/read';
import { jobsListHref } from '@/lib/jobs/view';

import { makeJob, makeUser, openDb, resetDb, T0, type UserActor } from './support';

const db = openDb();
let ana: UserActor;
let bia: UserActor;
const ctxOf = (user: UserActor): Ctx => ({ db, user, now: T0 });

beforeEach(async () => {
  await resetDb(db);
  ana = await makeUser(db, 'ana@example.com', 'ADMIN');
  bia = await makeUser(db, 'bia@example.com', 'ARTIST');
  // 60 jobs terminados (o #1 é o "Processador" velho), depois 2 na fila.
  for (let i = 1; i <= 60; i += 1) await makeJob(ctxOf(i % 2 === 0 ? bia : ana), { name: i === 1 ? 'SC07_Processador_WIDE' : `CEDAR_SH${String(i).padStart(2, '0')}` });
  await db.job.updateMany({ data: { status: 'DONE', finishedAt: T0 } });
  await makeJob(ctxOf(ana), { name: 'QUEUED_A', submit: true, frames: '1-10' });
  await makeJob(ctxOf(bia), { name: 'QUEUED_B', submit: true, frames: '1-10' });
});

afterAll(async () => {
  await db.$disconnect();
});

describe('the job list, a page at a time', () => {
  it('shows every unfinished job and the 50 newest finished ones, and says there is more', async () => {
    const list = await listJobs(ctxOf(ana));
    expect(list.rows).toHaveLength(52);
    expect(list.rows.slice(0, 3).map((row) => row.name)).toEqual(['QUEUED_B', 'QUEUED_A', 'CEDAR_SH60']);
    expect([list.more, list.limit, list.query]).toEqual([true, 50, null]);
    const all = await listJobs(ctxOf(ana), { limit: '100' });
    expect([all.rows.length, all.more]).toEqual([62, false]);
  });

  it('searches every job on the server, with typos, past the first page', async () => {
    const found = await listJobs(ctxOf(ana), { q: 'porcessador' });
    expect(found.rows.map((row) => row.name)).toEqual(['SC07_Processador_WIDE']);
    expect([found.query, found.more]).toEqual(['porcessador', false]);
    // Menos de 3 letras não busca.
    expect((await listJobs(ctxOf(ana), { q: 'sc' })).query).toBeNull();
    // Muitos achados: os `limit` mais perto, e há mais.
    const many = await listJobs(ctxOf(ana), { q: 'cedar', limit: 10 });
    expect([many.rows.length, many.more]).toEqual([10, true]);
  });

  it('"Only mine" filters on the server, and a bad limit does not drop the search', async () => {
    const mine = await listJobs(ctxOf(bia), { mine: true, limit: 'abc', q: 'queued' });
    expect(mine.rows.map((row) => row.name)).toEqual(['QUEUED_B']);
    expect(mine.limit).toBe(50);
  });

  it('builds the address of the list', () => {
    expect([jobsListHref('/jobs', {}), jobsListHref('/jobs', { q: ' cedar ', limit: 100 }), jobsListHref('/jobs', { limit: 50 })]).toEqual(['/jobs', '/jobs?q=cedar&limit=100', '/jobs']);
  });
});
