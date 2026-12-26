/**
 * OS ALERTAS DA FARM NO BANCO (marco 12): a conferência lê o Planner (um MCP de mentira), acha o Cedar
 * esperando atrás do Harbor com a entrega hoje, grava o alerta, o sininho e o app desktop do admin avisam, o
 * artista não vê nada; abrir conta como visto; a sugestão sobe a prioridade; o alerta muda, é dispensado e
 * resolve quando a situação passa. E o projeto do Planner do job: sugerido pelo nome, trocado pelo dono.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { runAlertCheck } from '@/lib/alerts/check';
import { alertsBell, getAlertDetail, listAlerts } from '@/lib/alerts/read';
import { runAlertAction } from '@/lib/alerts/store';
import type { PlannerConfig } from '@/lib/planner/client';
import { desktopSummary } from '@/lib/desktop/summary';
import { ForbiddenError, NotFoundError } from '@/lib/errors';
import { setJobPlannerProject } from '@/lib/jobs/commands';

import { at, makeJob, makeUser, openDb, resetDb, skipProbes, systemCtx, T0, userCtx, type UserActor } from './support';

const db = openDb();
const PLANNER: PlannerConfig = { url: 'https://planner.test/api/mcp', token: 'planner_test' };
// T0 é 12/10/2026, 09:00 em São Paulo.
const PROJECTS = [
  { code: 'hrb', name: 'Harbor', jobCode: 'JOB_HRB', status: 'ACTIVE', currentPhase: { label: 'Animated Renders R1', endDate: '2026-10-30' }, nextDelivery: { label: 'Master 30s 16x9 - Family', date: '2026-10-14' } },
  { code: 'cdr', name: 'Cedar', jobCode: 'JOB_CDR', status: 'ACTIVE', currentPhase: { label: 'Teaser Storyboards (animated) R2', endDate: '2026-10-12' }, nextDelivery: { label: 'C4D Files + Toolkits', date: '2026-10-12' } },
];

let calls: { url: string; auth: string | null; tool: string }[] = [];
const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body)) as { params: { name: string } };
  calls.push({ url: String(url), auth: new Headers(init?.headers).get('authorization'), tool: body.params.name });
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify(PROJECTS) }] } }), { headers: { 'content-type': 'application/json' } });
}) as typeof fetch;

let admin: UserActor;
let ana: UserActor;
let bia: UserActor;

beforeEach(async () => {
  await resetDb(db);
  calls = [];
  admin = await makeUser(db, 'admin@example.com', 'ADMIN');
  ana = await makeUser(db, 'ana@example.com');
  bia = await makeUser(db, 'bia@example.com');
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

/** Duas torres de 2 pistas ouvidas agora; Harbor renderizando nelas, 180 de 400, 6,1 min por frame; Cedar na fila, 480 frames. */
async function farm() {
  // As torres mandam sinal de vida a cada 30 s: na hora de cada conferência, elas acabaram de falar.
  const check = async (seconds: number, planner: PlannerConfig | null = PLANNER) => {
    await db.machine.updateMany({ data: { lastSeenAt: at(seconds) } });
    return runAlertCheck(systemCtx(db, at(seconds)), { planner, fetch: fakeFetch, env: {} });
  };
  await check(-60);
  const towers = await Promise.all(['TOWER-01', 'TOWER-02'].map((name) => db.machine.create({ data: { name, kind: 'TOWER', enabled: true, renderLanes: 2, lastSeenAt: T0 }, select: { id: true } })));
  const harbor = await makeJob(userCtx(db, ana, at(-7200)), { name: 'Harbor_CENA05', frames: '1-400', submit: true });
  const old = await makeJob(userCtx(db, ana, at(-90_000)), { name: 'Cedar_SH010', frames: '1-5', submit: true });
  const cedar = await makeJob(userCtx(db, ana, at(-6000)), { name: 'Cedar_SH020', frames: '1-480', submit: true });
  await skipProbes(db);
  await db.job.update({ where: { id: harbor.id }, data: { status: 'RENDERING', framesDone: 180 } });
  const running = await db.task.findMany({ where: { jobId: harbor.id, kind: 'RENDER' }, orderBy: { index: 'asc' }, take: 4, select: { id: true } });
  for (const [index, task] of running.entries()) await db.task.update({ where: { id: task.id }, data: { status: 'RUNNING', machineId: towers[index % 2]?.id ?? null } });
  const frameTask = running[0]?.id ?? '';
  for (let frame = 1; frame <= 5; frame += 1) await db.renderedFrame.create({ data: { jobId: harbor.id, taskId: frameTask, frame, seconds: 366, finishedAt: at(-600 + frame) } });
  // O tempo do frame do Cedar vem do job anterior do mesmo projeto.
  const oldTask = (await db.task.findFirstOrThrow({ where: { jobId: old.id, kind: 'RENDER' }, select: { id: true } })).id;
  await db.job.update({ where: { id: old.id }, data: { status: 'DONE' } });
  for (let frame = 1; frame <= 5; frame += 1) await db.renderedFrame.create({ data: { jobId: old.id, taskId: oldTask, frame, seconds: 240, finishedAt: at(-80_000) } });
  return { harbor, cedar, check };
}

describe('the farm alerts', () => {
  it('Cedar waits behind Harbor and delivers today: URGENT for the admins (bell and desktop app), nothing for the artists', async () => {
    const { cedar, check } = await farm();
    expect(calls).toEqual([{ url: PLANNER.url, auth: 'Bearer planner_test', tool: 'list_projects' }]);
    expect(await db.job.findMany({ orderBy: { number: 'asc' }, select: { name: true, plannerProject: true } })).toEqual([
      { name: 'Harbor_CENA05', plannerProject: 'hrb' },
      { name: 'Cedar_SH010', plannerProject: 'cdr' },
      { name: 'Cedar_SH020', plannerProject: 'cdr' },
    ]);

    const round = await check(0);
    expect(round).toMatchObject({ created: 1, planner: 'kept' });
    const alert = await db.alert.findFirstOrThrow();
    expect(alert).toMatchObject({ key: `deadline:job:${cedar.id}`, level: 'URGENT', status: 'OPEN', title: 'Cedar is waiting and delivers today', jobId: cedar.id });

    const adminDesk = await desktopSummary(userCtx(db, admin, at(60)), { since: at(-30).toISOString() });
    expect(adminDesk.events.map((event) => [event.kind, event.title, event.route])).toEqual([['alert', 'Urgent: Cedar is waiting and delivers today', `/alerts/${alert.id}`]]);
    expect((await desktopSummary(userCtx(db, ana, at(60)), { since: at(-30).toISOString() })).events.filter((event) => event.kind === 'alert')).toEqual([]);

    expect(await alertsBell(userCtx(db, admin, at(60)))).toMatchObject({ unseen: 1, items: [{ id: alert.id, tone: 'destructive', unread: true }] });
    expect(await alertsBell(userCtx(db, ana, at(60)))).toBeNull();
    expect(await rejection(listAlerts(userCtx(db, ana, at(60)), 'open', true))).toBeInstanceOf(ForbiddenError);

    const list = await listAlerts(userCtx(db, admin, at(60)), 'open', true);
    expect(list.rows[0]).toMatchObject({ level: 'Urgent', unread: true, project: { name: 'Cedar', verdictTone: 'bad' }, suggestion: { id: 'priority', button: 'Set priority 76', strong: true } });

    const detail = await getAlertDetail(userCtx(db, admin, at(90)), alert.id);
    expect(detail.data.suggestions.map((item) => item.id)).toEqual(['priority', 'open']);
    expect(await alertsBell(userCtx(db, admin, at(100)))).toMatchObject({ unseen: 0 });
  });

  it('the suggestion raises the priority; the alert then gets softer (no new notice), is dismissed, and resolves when the job is done', async () => {
    const { cedar, check } = await farm();
    await check(0);
    const alert = await db.alert.findFirstOrThrow();
    expect(await rejection(runAlertAction(userCtx(db, ana, at(30)), { id: alert.id, action: 'apply', suggestion: 'priority' }, { clouds: {} }))).toBeInstanceOf(ForbiddenError);
    expect(await runAlertAction(userCtx(db, admin, at(30)), { id: alert.id, action: 'apply', suggestion: 'priority' }, { clouds: {} })).toEqual({ ok: true, done: `set #${cedar.number} to priority 76` });
    expect((await db.job.findUniqueOrThrow({ where: { id: cedar.id } })).priority).toBe(76);

    await check(300);
    const softer = await db.alert.findUniqueOrThrow({ where: { id: alert.id } });
    expect(softer).toMatchObject({ level: 'WARNING', title: `#${cedar.number} Cedar_SH020 is tight on time`, notifiedAt: alert.notifiedAt });
    expect((softer.history as { text: string }[]).map((item) => item.text)).toEqual([
      'Created: #1 Harbor_CENA05 holds the 4 GPUs. Ends about 22:35; the render is needed by 20:00.',
      `admin@example.com set #${cedar.number} to priority 76.`,
      'Updated: Ends about 17:05; the render is needed by 20:00.',
    ]);

    await runAlertAction(userCtx(db, admin, at(310)), { id: alert.id, action: 'dismiss' }, { clouds: {} });
    await check(600);
    expect(await db.alert.findUniqueOrThrow({ where: { id: alert.id } })).toMatchObject({ status: 'DISMISSED' });

    await db.job.update({ where: { id: cedar.id }, data: { status: 'DONE' } });
    await check(900);
    expect(await db.alert.findUniqueOrThrow({ where: { id: alert.id } })).toMatchObject({ status: 'RESOLVED', resolvedAt: at(900) });
  });

  it('without Planner, the raw rule: Cedar has waited over an hour (WARNING)', async () => {
    const { cedar, check } = await farm();
    await check(0, null);
    expect(await db.alert.findMany({ select: { key: true, level: true } })).toEqual([{ key: `stuck:job:${cedar.id}`, level: 'WARNING' }]);
    expect((await listAlerts(userCtx(db, admin, at(10)), 'open', false)).checked).not.toContain('Planner');
  });

  it('the Planner project of a job: the owner or an admin changes it; another artist cannot; an unknown code is refused', async () => {
    const { cedar } = await farm();
    expect(await setJobPlannerProject(userCtx(db, ana, at(10)), { number: cedar.number, plannerProject: 'hrb' })).toEqual({ number: cedar.number, plannerProject: 'hrb' });
    expect(await db.jobEvent.findFirst({ where: { jobId: cedar.id, kind: 'job.project' }, select: { message: true } })).toEqual({ message: 'Planner project: Harbor.' });
    expect(await rejection(setJobPlannerProject(userCtx(db, bia, at(10)), { number: cedar.number, plannerProject: null }))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(setJobPlannerProject(userCtx(db, admin, at(10)), { number: cedar.number, plannerProject: 'nope' }))).toBeInstanceOf(NotFoundError);
    await setJobPlannerProject(userCtx(db, admin, at(20)), { number: cedar.number, plannerProject: null });
    expect((await db.job.findUniqueOrThrow({ where: { id: cedar.id } })).plannerProject).toBeNull();
  });
});
