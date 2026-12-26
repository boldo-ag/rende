/**
 * OS PROJETOS DO PLANNER NO RENDE (marco 12) — o prazo do render de cada projeto, a sugestão do projeto pelo nome
 * do job, e a cópia no banco que o worker atualiza a cada 15 min (`PlannerProject`).
 *
 * O PRAZO DO RENDER: a primeira data entre o fim da fase de agora e a próxima entrega (o Planner guarda dias, sem
 * hora: vale o fim do dia, 24h em São Paulo), menos 4 h para a pós. Cedar com a fase acabando em 21/10 → render
 * até 21/10 às 20:00.
 *
 * A SUGESTÃO PELO NOME, do mais forte ao mais fraco: o nome inteiro do projeto no nome do job
 * ("Meadow_Lite_SC01" → Meadow Lite); o fim do código do job ("LG50" de `JOB_LG50`) como uma palavra do
 * nome; a primeira palavra do projeto, com 4 letras ou mais ("Harbor_CENA05" → Harbor). Empate no mesmo
 * nível: nenhuma (melhor não sugerir que sugerir errado).
 */

import type { Ctx } from '@/lib/ctx';
import { foldText } from '@/lib/jobs/search';

import type { PlannerProjectRow } from './client';

/** As horas que a pós precisa depois do render. */
export const POST_HOURS = 4;
const HOUR_MS = 60 * 60 * 1000;

/** O começo do dia `2026-10-21` em São Paulo (sem horário de verão desde 2019: UTC−3). */
export function saoPauloDayStart(day: string): Date {
  return new Date(`${day}T00:00:00-03:00`);
}

/** O dia de São Paulo de um instante (`2026-10-21`). */
export function saoPauloDay(at: Date): string {
  return new Date(at.getTime() - 3 * HOUR_MS).toISOString().slice(0, 10);
}

export interface RenderDeadline {
  readonly at: Date;
  /** O que decidiu: `Teaser Storyboards (animated) R2`. */
  readonly label: string;
}

/** O prazo do render de um projeto, ou `null` (sem fase nem entrega com data). */
export function renderDeadlineOf(row: Pick<PlannerProjectRow, 'currentPhase' | 'nextDelivery'>): RenderDeadline | null {
  const dates = [
    row.currentPhase?.endDate == null ? null : { day: row.currentPhase.endDate, label: row.currentPhase.label },
    row.nextDelivery?.date == null ? null : { day: row.nextDelivery.date, label: row.nextDelivery.label },
  ].filter((item): item is { day: string; label: string } => item !== null);
  if (dates.length === 0) return null;
  const first = dates.reduce((a, b) => (b.day < a.day ? b : a));
  return { at: new Date(saoPauloDayStart(first.day).getTime() + (24 - POST_HOURS) * HOUR_MS), label: first.label };
}

function words(text: string): string[] {
  return foldText(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== '');
}

/** O projeto do Planner que o nome do job sugere, ou `null`. */
export function suggestPlannerProject(jobName: string, projects: readonly { readonly code: string; readonly name: string; readonly jobCode: string | null }[]): string | null {
  const jobWords = words(jobName);
  const joined = ` ${jobWords.join(' ')} `;
  const strength = (project: (typeof projects)[number]): number => {
    const name = words(project.name);
    if (name.length > 1 && joined.includes(` ${name.join(' ')} `)) return 3;
    const codeTail = project.jobCode === null ? null : (words(project.jobCode).at(-1) ?? null);
    if (codeTail !== null && codeTail.length >= 3 && jobWords.includes(codeTail)) return 2;
    const first = name[0];
    if (first !== undefined && first.length >= 4 && jobWords.includes(first)) return 1;
    return 0;
  };
  const scored = projects.map((project) => ({ code: project.code, score: strength(project) })).filter((item) => item.score > 0);
  const best = Math.max(0, ...scored.map((item) => item.score));
  const top = scored.filter((item) => item.score === best);
  return top.length === 1 ? (top[0]?.code ?? null) : null;
}

/** Guarda a cópia: os que vieram, ativos; os que sumiram da lista (ou não estão ACTIVE), inativos. */
export async function syncPlannerProjects(ctx: Ctx, rows: readonly PlannerProjectRow[]): Promise<number> {
  for (const row of rows) {
    const deadline = renderDeadlineOf(row);
    const data = {
      name: row.name,
      jobCode: row.jobCode ?? null,
      active: row.status === 'ACTIVE',
      phaseLabel: row.currentPhase?.label ?? null,
      phaseEnd: row.currentPhase?.endDate == null ? null : new Date(`${row.currentPhase.endDate}T00:00:00Z`),
      deliveryLabel: row.nextDelivery?.label ?? null,
      deliveryDate: row.nextDelivery?.date == null ? null : new Date(`${row.nextDelivery.date}T00:00:00Z`),
      renderDeadline: deadline?.at ?? null,
      deadlineLabel: deadline?.label ?? null,
      fetchedAt: ctx.now,
    };
    await ctx.db.plannerProject.upsert({ where: { code: row.code }, create: { code: row.code, ...data }, update: data });
  }
  await ctx.db.plannerProject.updateMany({ where: { code: { notIn: rows.map((row) => row.code) } }, data: { active: false } });
  return rows.length;
}

export interface PlannerChoice {
  readonly code: string;
  readonly name: string;
  readonly jobCode: string | null;
}

/** Os projetos ativos, por nome (o select do New job e da página do job). */
export async function plannerChoices(ctx: Ctx): Promise<PlannerChoice[]> {
  return ctx.db.plannerProject.findMany({ where: { active: true }, orderBy: { name: 'asc' }, select: { code: true, name: true, jobCode: true } });
}

/** A sugestão para um job que nasce, já do banco (sem cópia do Planner, nenhuma). */
export async function suggestProjectFor(ctx: Ctx, jobName: string): Promise<string | null> {
  return suggestPlannerProject(jobName, await plannerChoices(ctx));
}
