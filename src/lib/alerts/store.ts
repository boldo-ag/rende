/**
 * OS ALERTAS NO BANCO (marco 12) — o que o worker acha vira `Alert`, um por situação (`key`):
 *
 *   achou e não existe        cria (OPEN), e o app desktop avisa
 *   achou e existe            muda o texto e os números; se subiu de nível, volta a ser "novo" (avisa de novo,
 *                             e o DISMISSED reabre)
 *   não achou mais            RESOLVED
 *
 * E o que os admins fazem: ver (o "novo" some), dispensar, adiar 2 h e usar uma sugestão (subir a prioridade,
 * ligar máquinas na nuvem). Cada coisa entra no histórico do alerta.
 */

import { z } from 'zod';

import { requireAlertAdmin } from '@/lib/auth/permissions';
import { takenNames, addCloudMachine } from '@/lib/cloud/vms';
import { suggestCloudName } from '@/lib/cloud/catalog';
import type { CloudSet } from '@/lib/cloud/provider';
import { parseInput } from '@/lib/command';
import { requireUser, type Ctx } from '@/lib/ctx';
import type { AlertLevel, Prisma } from '@/lib/db/types';
import { ConflictError, NotFoundError } from '@/lib/errors';
import { setJobPriority } from '@/lib/jobs/commands';

import type { AlertData, Finding, QuietJob, Suggestion } from './rules';

const RANK: Readonly<Record<AlertLevel, number>> = { INFO: 0, WARNING: 1, FARM: 1, URGENT: 2 };
export const LEVEL_WORD: Readonly<Record<AlertLevel, string>> = { URGENT: 'Urgent', WARNING: 'Warning', FARM: 'Farm', INFO: 'Info' };
const HISTORY_MAX = 30;
/** Um "Updated" a cada meia hora, no máximo: os números mudam a cada conferência. */
const UPDATE_EVERY_MS = 30 * 60_000;
export const SNOOZE_HOURS = 2;

export interface HistoryItem {
  readonly at: string;
  readonly text: string;
}

const History = z.array(z.object({ at: z.string(), text: z.string() }));

export function historyOf(value: unknown): HistoryItem[] {
  const parsed = History.safeParse(value);
  return parsed.success ? parsed.data : [];
}

function push(history: readonly HistoryItem[], at: Date, text: string): HistoryItem[] {
  return [...history, { at: at.toISOString(), text }].slice(-HISTORY_MAX);
}

const asJson = (value: unknown): Prisma.InputJsonValue => value as Prisma.InputJsonValue;

export interface ApplyResult {
  readonly created: number;
  readonly updated: number;
  readonly resolved: number;
}

/** Grava a conferência: cria, muda e resolve. E guarda o rodapé (os jobs que o filtro do Planner deixou quietos). */
export async function applyFindings(ctx: Ctx, findings: readonly Finding[], quiet: readonly QuietJob[], plannerAt: Date | null): Promise<ApplyResult> {
  const now = ctx.now;
  const current = await ctx.db.alert.findMany({ where: { status: { in: ['OPEN', 'DISMISSED'] } } });
  const byKey = new Map(current.map((alert) => [alert.key, alert]));
  let created = 0;
  let updated = 0;
  for (const finding of findings) {
    const before = byKey.get(finding.key);
    byKey.delete(finding.key);
    if (before === undefined) {
      await ctx.db.alert.create({
        data: { key: finding.key, kind: finding.kind, level: finding.level, title: finding.title, detail: finding.detail, data: asJson(finding.data), jobId: finding.jobId, notifiedAt: now, history: asJson(push([], now, `Created: ${finding.detail}`)) },
      });
      created += 1;
      continue;
    }
    const levelUp = RANK[finding.level] > RANK[before.level];
    if (before.status === 'DISMISSED' && !levelUp) continue;
    let history = historyOf(before.history);
    const lastUpdate = history.findLast((item) => item.text.startsWith('Updated') || item.text.startsWith('Created'));
    if (levelUp) history = push(history, now, `Now ${LEVEL_WORD[finding.level].toLowerCase()}: ${finding.detail}`);
    else if (finding.title !== before.title || (finding.detail !== before.detail && (lastUpdate === undefined || now.getTime() - Date.parse(lastUpdate.at) >= UPDATE_EVERY_MS))) history = push(history, now, `Updated: ${finding.detail}`);
    await ctx.db.alert.update({
      where: { id: before.id },
      data: {
        level: finding.level,
        title: finding.title,
        detail: finding.detail,
        data: asJson(finding.data),
        jobId: finding.jobId,
        history: asJson(history),
        ...(levelUp ? { notifiedAt: now, status: 'OPEN', dismissedAt: null, snoozedUntil: null } : {}),
      },
    });
    if (levelUp) await ctx.db.alertSeen.deleteMany({ where: { alertId: before.id } });
    updated += 1;
  }
  for (const gone of byKey.values()) {
    await ctx.db.alert.update({ where: { id: gone.id }, data: { status: 'RESOLVED', resolvedAt: now, history: asJson(push(historyOf(gone.history), now, 'Resolved: the situation passed.')) } });
  }
  await ctx.db.alertCheck.upsert({ where: { id: 'last' }, create: { id: 'last', checkedAt: now, plannerAt, quiet: asJson(quiet) }, update: { checkedAt: now, plannerAt, quiet: asJson(quiet) } });
  return { created, updated, resolved: byKey.size };
}

// ─────────────────────────────── O que os admins fazem ───────────────────────────────

const AlertRef = z.object({ id: z.string().min(1).max(64) });

async function findAlert(ctx: Ctx, id: string) {
  const alert = await ctx.db.alert.findUnique({ where: { id } });
  if (alert === null) throw new NotFoundError('Alert', id);
  return alert;
}

/** Visto por quem olha (um, ou todos os abertos). */
export async function markAlertsSeen(ctx: Ctx, input: { readonly id?: string }): Promise<number> {
  requireAlertAdmin(ctx.user);
  const user = requireUser(ctx);
  const ids = input.id === undefined ? (await ctx.db.alert.findMany({ where: { status: 'OPEN' }, select: { id: true } })).map((row) => row.id) : [(await findAlert(ctx, input.id)).id];
  for (const alertId of ids) {
    await ctx.db.alertSeen.upsert({ where: { alertId_userId: { alertId, userId: user.id } }, create: { alertId, userId: user.id, seenAt: ctx.now }, update: { seenAt: ctx.now } });
  }
  return ids.length;
}

export async function dismissAlert(ctx: Ctx, input: unknown): Promise<void> {
  const { id } = parseInput(AlertRef, input);
  requireAlertAdmin(ctx.user);
  const user = requireUser(ctx);
  const alert = await findAlert(ctx, id);
  if (alert.status !== 'OPEN') return;
  await ctx.db.alert.update({ where: { id }, data: { status: 'DISMISSED', dismissedAt: ctx.now, history: asJson(push(historyOf(alert.history), ctx.now, `Dismissed by ${user.email}.`)) } });
}

export async function snoozeAlert(ctx: Ctx, input: unknown): Promise<Date> {
  const { id } = parseInput(AlertRef, input);
  requireAlertAdmin(ctx.user);
  const user = requireUser(ctx);
  const alert = await findAlert(ctx, id);
  const until = new Date(ctx.now.getTime() + SNOOZE_HOURS * 3_600_000);
  await ctx.db.alert.update({ where: { id }, data: { snoozedUntil: until, history: asJson(push(historyOf(alert.history), ctx.now, `Snoozed for ${SNOOZE_HOURS} h by ${user.email}.`)) } });
  return until;
}

export const ApplySuggestionInput = z.object({ id: z.string().min(1).max(64), suggestion: z.string().min(1).max(40) });

export interface ApplyDeps {
  readonly clouds: CloudSet;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/** Usa uma sugestão do alerta: o que ela diz, com os poderes de quem clicou (um admin). */
export async function applySuggestion(ctx: Ctx, input: unknown, deps: ApplyDeps): Promise<{ readonly done: string }> {
  const { id, suggestion: wanted } = parseInput(ApplySuggestionInput, input);
  requireAlertAdmin(ctx.user);
  const user = requireUser(ctx);
  const alert = await findAlert(ctx, id);
  if (alert.status === 'RESOLVED') throw new ConflictError('ALERT_RESOLVED', 'This alert is already resolved.', { hint: 'The situation passed: nothing to do.' });
  const suggestion = (alert.data as unknown as AlertData).suggestions.find((item: Suggestion) => item.id === wanted);
  if (suggestion === undefined) throw new NotFoundError('Suggestion', wanted);
  let done: string;
  switch (suggestion.action.kind) {
    case 'priority': {
      await setJobPriority(ctx, { number: suggestion.action.jobNumber, priority: suggestion.action.priority });
      done = `set #${suggestion.action.jobNumber} to priority ${suggestion.action.priority}`;
      break;
    }
    case 'cloud': {
      const names: string[] = [];
      for (let n = 0; n < suggestion.action.count; n += 1) {
        const name = suggestCloudName(await takenNames(ctx));
        await addCloudMachine(ctx, deps.clouds, { name, product: suggestion.action.product, idleShutdown: true }, deps.env);
        names.push(name);
      }
      done = `turned on ${names.join(' and ')} in the cloud`;
      break;
    }
    case 'link':
      return { done: 'link' };
  }
  await ctx.db.alert.update({ where: { id }, data: { history: asJson(push(historyOf(alert.history), ctx.now, `${user.email} ${done}.`)) } });
  return { done };
}

export const AlertActionInput = z.object({ id: z.string().min(1).max(64), action: z.enum(['seen', 'dismiss', 'snooze', 'apply']), suggestion: z.string().min(1).max(40).optional() });

/** `POST /api/alerts/:id/:action` (o `suggestion` vem no corpo, no `apply`). */
export async function runAlertAction(ctx: Ctx, input: unknown, deps: ApplyDeps): Promise<{ readonly ok: true; readonly done?: string }> {
  const data = parseInput(AlertActionInput, input);
  switch (data.action) {
    case 'seen':
      await markAlertsSeen(ctx, { id: data.id });
      return { ok: true };
    case 'dismiss':
      await dismissAlert(ctx, { id: data.id });
      return { ok: true };
    case 'snooze':
      await snoozeAlert(ctx, { id: data.id });
      return { ok: true };
    case 'apply':
      return { ok: true, ...(await applySuggestion(ctx, { id: data.id, suggestion: data.suggestion ?? '' }, deps)) };
  }
}
