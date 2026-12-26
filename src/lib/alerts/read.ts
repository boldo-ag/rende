/**
 * O QUE AS TELAS DOS ALERTAS LEEM (marco 12) — o sininho do topo, a lista `/alerts`, um alerta aberto
 * (`/alerts/<id>`) e os avisos do app desktop. Tudo pronto para a tela (a lei de camadas). Só os admins: para os
 * outros, o sininho não existe e as páginas respondem 403.
 *
 * "NOVO": o alerta aberto que quem olha ainda não viu desde o último aviso dele (nasceu ou subiu de nível). O
 * adiado (Snooze) e o INFO não contam no número do sininho nem viram aviso no app desktop.
 */

import { can, requireAlertAdmin } from '@/lib/auth/permissions';
import { requireUser, type Ctx } from '@/lib/ctx';
import type { Alert, AlertLevel, Prisma } from '@/lib/db/types';
import { NotFoundError } from '@/lib/errors';
import { ago, type Tone } from '@/lib/jobs/labels';

import { whenLabel, type AlertData, type QuietJob } from './rules';
import { historyOf, LEVEL_WORD } from './store';

export const LEVEL_TONE: Readonly<Record<AlertLevel, Tone>> = { URGENT: 'destructive', WARNING: 'caution', FARM: 'brand', INFO: 'neutral' };
const RANK: Readonly<Record<AlertLevel, number>> = { URGENT: 0, WARNING: 1, FARM: 2, INFO: 3 };

export type AlertsShow = 'open' | 'resolved' | 'all';

export function alertsShowOf(value: string | undefined): AlertsShow {
  return value === 'resolved' || value === 'all' ? value : 'open';
}

/** O alerta que conta no sininho: aberto, não INFO, não adiado. */
function loudWhere(now: Date): Prisma.AlertWhereInput {
  return { status: 'OPEN', level: { not: 'INFO' }, OR: [{ snoozedUntil: null }, { snoozedUntil: { lt: now } }] };
}

export interface BellItem {
  readonly id: string;
  readonly tone: Tone;
  readonly title: string;
  readonly sub: string;
  readonly when: string;
  readonly unread: boolean;
}

export interface Bell {
  readonly unseen: number;
  readonly items: readonly BellItem[];
}

/** O sininho, ou `null` (quem olha não é admin). */
export async function alertsBell(ctx: Ctx): Promise<Bell | null> {
  if (ctx.user.kind !== 'user' || !can(ctx.user.role, 'alert:manage')) return null;
  const userId = ctx.user.id;
  const rows = await ctx.db.alert.findMany({ where: loudWhere(ctx.now), orderBy: { notifiedAt: 'desc' }, take: 50, select: { id: true, level: true, title: true, detail: true, notifiedAt: true, seen: { where: { userId }, select: { userId: true } } } });
  const sorted = [...rows].sort((a, b) => RANK[a.level] - RANK[b.level] || b.notifiedAt.getTime() - a.notifiedAt.getTime());
  return {
    unseen: rows.filter((row) => row.seen.length === 0).length,
    items: sorted.slice(0, 4).map((row) => ({ id: row.id, tone: LEVEL_TONE[row.level], title: row.title, sub: row.detail, when: ago(row.notifiedAt, ctx.now), unread: row.seen.length === 0 })),
  };
}

export interface AlertRow {
  readonly id: string;
  readonly level: string;
  readonly tone: Tone;
  readonly title: string;
  readonly detail: string;
  readonly unread: boolean;
  readonly status: 'Open' | 'Resolved' | 'Dismissed';
  /** `Snoozed until 17:05`, ou `null`. */
  readonly snoozed: string | null;
  readonly when: string;
  readonly job: AlertData['job'];
  readonly project: { readonly name: string; readonly line: string; readonly verdict: string | null; readonly verdictTone: 'good' | 'bad' | 'neutral' | null } | null;
  /** O botão da lista: a sugestão recomendada (ou a primeira). */
  readonly suggestion: { readonly id: string; readonly button: string; readonly href: string | null; readonly strong: boolean } | null;
}

const STATUS_WORD = { OPEN: 'Open', RESOLVED: 'Resolved', DISMISSED: 'Dismissed' } as const;

function dataOf(alert: Pick<Alert, 'data'>): AlertData {
  const data = alert.data as unknown as Partial<AlertData> | null;
  return { facts: data?.facts ?? [], planner: data?.planner ?? [], suggestions: data?.suggestions ?? [], job: data?.job ?? null };
}

function rowOf(alert: Alert & { readonly seen: readonly unknown[] }, now: Date): AlertRow {
  const data = dataOf(alert);
  const first = data.planner[0];
  const pick = data.suggestions.find((item) => item.recommended) ?? data.suggestions[0];
  const snoozed = alert.snoozedUntil !== null && alert.snoozedUntil > now ? `Snoozed until ${whenLabel(alert.snoozedUntil, now)}` : null;
  return {
    id: alert.id,
    level: LEVEL_WORD[alert.level],
    tone: LEVEL_TONE[alert.level],
    title: alert.title,
    detail: alert.detail,
    unread: alert.status === 'OPEN' && alert.seen.length === 0,
    status: STATUS_WORD[alert.status],
    snoozed,
    when: ago(alert.status === 'RESOLVED' ? (alert.resolvedAt ?? alert.updatedAt) : alert.notifiedAt, now),
    job: data.job,
    project: first === undefined ? null : { name: first.project, line: first.lines[0] ?? '', verdict: first.verdict?.text ?? null, verdictTone: first.verdict?.tone ?? null },
    // A nuvem custa dinheiro: na lista, o botão abre o alerta, onde estão o preço e a conta.
    suggestion: pick === undefined || alert.status === 'RESOLVED' ? null : { id: pick.id, button: pick.button, href: pick.action.kind === 'link' ? pick.action.href : pick.action.kind === 'cloud' ? `/alerts/${alert.id}` : null, strong: pick.recommended },
  };
}

export interface AlertList {
  readonly rows: readonly AlertRow[];
  readonly open: number;
  readonly unseen: number;
  /** `Checked 2 min ago · Planner read 9 min ago` */
  readonly checked: string;
  readonly plannerOn: boolean;
  readonly quiet: readonly QuietJob[];
}

const SHOW_WHERE: Readonly<Record<AlertsShow, Prisma.AlertWhereInput>> = { open: { status: 'OPEN' }, resolved: { status: { in: ['RESOLVED', 'DISMISSED'] } }, all: {} };

export async function listAlerts(ctx: Ctx, show: AlertsShow, plannerOn: boolean): Promise<AlertList> {
  requireAlertAdmin(ctx.user);
  const user = requireUser(ctx);
  const [rows, open, check] = await Promise.all([
    ctx.db.alert.findMany({ where: SHOW_WHERE[show], orderBy: [{ updatedAt: 'desc' }], take: 200, include: { seen: { where: { userId: user.id }, select: { userId: true } } } }),
    ctx.db.alert.count({ where: { status: 'OPEN' } }),
    ctx.db.alertCheck.findUnique({ where: { id: 'last' } }),
  ]);
  const sorted = show === 'open' ? [...rows].sort((a, b) => RANK[a.level] - RANK[b.level] || b.notifiedAt.getTime() - a.notifiedAt.getTime()) : rows;
  const quiet = Array.isArray(check?.quiet) ? (check.quiet as unknown as QuietJob[]) : [];
  const parts = [check === null ? 'Not checked yet' : `Checked ${ago(check.checkedAt, ctx.now)}`];
  if (plannerOn) parts.push(check?.plannerAt == null ? 'Planner not read yet' : `Planner read ${ago(check.plannerAt, ctx.now)}`);
  return {
    rows: sorted.map((row) => rowOf(row, ctx.now)),
    open,
    unseen: rows.filter((row) => row.status === 'OPEN' && row.seen.length === 0 && row.level !== 'INFO').length,
    checked: parts.join(' · '),
    plannerOn,
    quiet,
  };
}

export interface AlertDetailView extends AlertRow {
  readonly data: AlertData;
  readonly history: readonly { readonly when: string; readonly text: string }[];
  /** `Open · created 15:01 · updated 15:05 · to admins` */
  readonly meta: string;
  readonly canAct: boolean;
}

/** Um alerta, e quem abre passa a ter visto. */
export async function getAlertDetail(ctx: Ctx, id: string): Promise<AlertDetailView> {
  requireAlertAdmin(ctx.user);
  const user = requireUser(ctx);
  const alert = await ctx.db.alert.findUnique({ where: { id }, include: { seen: { where: { userId: user.id }, select: { userId: true } } } });
  if (alert === null) throw new NotFoundError('Alert', id);
  if (alert.status === 'OPEN' && alert.seen.length === 0) await ctx.db.alertSeen.create({ data: { alertId: alert.id, userId: user.id, seenAt: ctx.now } });
  const row = rowOf(alert, ctx.now);
  const meta = [row.status, `created ${whenLabel(alert.createdAt, ctx.now)}`, `updated ${whenLabel(alert.updatedAt, ctx.now)}`, ...(row.snoozed === null ? [] : [row.snoozed]), 'to admins'];
  return {
    ...row,
    data: dataOf(alert),
    history: historyOf(alert.history)
      .reverse()
      .map((item) => ({ when: whenLabel(new Date(item.at), ctx.now), text: item.text })),
    meta: meta.join(' · '),
    canAct: alert.status !== 'RESOLVED',
  };
}

export interface AlertNotice {
  readonly id: string;
  readonly title: string;
  readonly text: string;
  readonly route: string;
  readonly at: string;
}

/** Os avisos do app desktop desde `since` (só para o admin): o que nasceu ou subiu de nível. */
export async function alertNotices(ctx: Ctx, since: Date): Promise<AlertNotice[]> {
  if (ctx.user.kind !== 'user' || !can(ctx.user.role, 'alert:manage')) return [];
  const rows = await ctx.db.alert.findMany({ where: { ...loudWhere(ctx.now), notifiedAt: { gt: since, lte: ctx.now } }, orderBy: { notifiedAt: 'asc' }, take: 10, select: { id: true, level: true, title: true, detail: true, notifiedAt: true } });
  return rows.map((row) => ({ id: `alert:${row.id}:${row.notifiedAt.getTime()}`, title: `${LEVEL_WORD[row.level]}: ${row.title}`, text: row.detail, route: `/alerts/${row.id}`, at: row.notifiedAt.toISOString() }));
}
