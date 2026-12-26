/**
 * O RESUMO DO APP DESKTOP (16/10/2026) — o que alimenta o número no Dock (no Windows, a bolinha na barra de
 * tarefas) e os avisos do sistema. O desenho é o de outro app nosso (`desktop-summary.ts` de lá); o conteúdo é do Rende:
 *
 *   `active` — quantos jobs SEUS estão na farm agora (renderizando ou na fila): o número do ícone;
 *   `events` — o que aconteceu com os seus jobs desde a última pergunta: a cena analisada (ou com problema), o
 *              job pronto ou falho, a entrega no Drive (ou a falha dela). Clicar no aviso abre o job.
 *
 * OS ALERTAS DA FARM (marco 12): para o admin, `events` traz também o alerta que nasceu ou subiu de nível
 * (`kind: 'alert'`, primeiro da lista); o clique abre `/alerts/<id>`. O app já mostra qualquer `kind`: não precisa
 * de versão nova dele.
 *
 * O app pergunta de tempos em tempos com o `since` que o próprio servidor deu na resposta anterior (o relógio é
 * um só). A primeira pergunta não manda `since` e não traz aviso: ao abrir o app, ninguém quer a enxurrada do
 * que já sabia. Mais de um dia sem perguntar (o computador dormiu) também não vira enxurrada: vale só o último dia.
 */

import { z } from 'zod';

import { alertNotices } from '@/lib/alerts/read';
import { parseInput } from '@/lib/command';
import type { Ctx } from '@/lib/ctx';
import { ForbiddenError } from '@/lib/errors';

export const DesktopSummaryInput = z.object({ since: z.iso.datetime().optional() });
export type DesktopSummaryInput = z.input<typeof DesktopSummaryInput>;

export type DesktopEventKind = 'analyzed' | 'scene-problem' | 'done' | 'failed' | 'delivered' | 'delivery-failed' | 'alert';

export interface DesktopEvent {
  readonly id: string;
  readonly kind: DesktopEventKind;
  /** A frase do aviso: `Job #25 is done`. */
  readonly title: string;
  /** O nome do job. */
  readonly text: string;
  /** Aonde o clique leva: `/jobs/25`. */
  readonly route: string;
  readonly at: string;
}

export interface DesktopSummary {
  /** Quantos jobs da pessoa estão renderizando ou na fila agora. */
  readonly active: number;
  readonly events: readonly DesktopEvent[];
  /** O `since` da próxima pergunta. */
  readonly now: string;
}

/** Os eventos da atividade do job que viram aviso, e a frase de cada um. */
const NOTICE: Readonly<Record<string, { readonly kind: DesktopEventKind; readonly title: (number: number) => string }>> = {
  'probe.done': { kind: 'analyzed', title: (n) => `Job #${n}: the scene was analyzed` },
  'probe.failed': { kind: 'scene-problem', title: (n) => `Job #${n}: the scene could not be read` },
  'probe.blocked': { kind: 'scene-problem', title: (n) => `Job #${n}: the scene is missing a texture` },
  'job.done': { kind: 'done', title: (n) => `Job #${n} is done` },
  'job.failed': { kind: 'failed', title: (n) => `Job #${n} failed` },
  'delivery.done': { kind: 'delivered', title: (n) => `Job #${n} is on Drive` },
  'delivery.failed': { kind: 'delivery-failed', title: (n) => `Job #${n}: the Drive delivery failed` },
};

const MAX_EVENTS = 20;
const DAY_MS = 24 * 60 * 60 * 1000;

export async function desktopSummary(ctx: Ctx, input: DesktopSummaryInput): Promise<DesktopSummary> {
  const data = parseInput(DesktopSummaryInput, input);
  if (ctx.user.kind !== 'user') throw new ForbiddenError('Only a signed-in person has a desktop summary.');
  const owner = ctx.user.id;
  const now = ctx.now.toISOString();
  const active = await ctx.db.job.count({ where: { ownerId: owner, deletedAt: null, status: { in: ['RENDERING', 'QUEUED'] } } });
  if (data.since === undefined) return { active, events: [], now };

  const since = new Date(Math.max(Date.parse(data.since), ctx.now.getTime() - DAY_MS));
  const rows = await ctx.db.jobEvent.findMany({
    where: { kind: { in: Object.keys(NOTICE) }, createdAt: { gt: since, lte: ctx.now }, job: { ownerId: owner, deletedAt: null } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: MAX_EVENTS,
    select: { id: true, kind: true, createdAt: true, job: { select: { number: true, name: true } } },
  });
  const events = rows.flatMap((row): DesktopEvent[] => {
    const notice = NOTICE[row.kind];
    if (notice === undefined) return [];
    return [{ id: row.id, kind: notice.kind, title: notice.title(row.job.number), text: row.job.name, route: `/jobs/${row.job.number}`, at: row.createdAt.toISOString() }];
  });
  const alerts = (await alertNotices(ctx, since)).map((notice): DesktopEvent => ({ ...notice, kind: 'alert' }));
  return { active, events: [...alerts, ...events], now };
}
