/**
 * A CONFERÊNCIA DOS ALERTAS (marco 12) — o que o worker roda a cada 5 min: lê o Planner (a cada 15 min, se ele
 * está ligado), tira a foto da farm, passa pelos critérios e grava. Sem o Planner, os critérios valem crus.
 * O Planner fora do ar não para a conferência: vale a última cópia, e o log diz o erro.
 */

import { fetchPlannerProjects, type PlannerConfig } from '@/lib/planner/client';
import { syncPlannerProjects } from '@/lib/planner/projects';
import { pickCloud, type CloudSet } from '@/lib/cloud/provider';
import type { Ctx } from '@/lib/ctx';

import { evaluate } from './rules';
import { readSnapshot } from './snapshot';
import { applyFindings, type ApplyResult } from './store';

export const ALERT_CHECK_EVERY_MS = 5 * 60_000;
export const PLANNER_EVERY_MS = 15 * 60_000;

export interface CheckDeps {
  readonly planner: PlannerConfig | null;
  /** As nuvens do servidor: a sugestão usa o estoque do provedor padrão (o mesmo que o botão liga). */
  readonly clouds?: CloudSet;
  readonly fetch?: typeof fetch;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export interface CheckResult extends ApplyResult {
  readonly findings: number;
  readonly planner: 'read' | 'kept' | 'off' | { readonly error: string };
}

export async function runAlertCheck(ctx: Ctx, deps: CheckDeps): Promise<CheckResult> {
  const last = await ctx.db.alertCheck.findUnique({ where: { id: 'last' }, select: { plannerAt: true } });
  let plannerAt = last?.plannerAt ?? null;
  let planner: CheckResult['planner'] = deps.planner === null ? 'off' : 'kept';
  if (deps.planner !== null && (plannerAt === null || ctx.now.getTime() - plannerAt.getTime() >= PLANNER_EVERY_MS)) {
    try {
      await syncPlannerProjects(ctx, await fetchPlannerProjects(deps.planner, deps.fetch));
      plannerAt = ctx.now;
      planner = 'read';
    } catch (error) {
      planner = { error: error instanceof Error ? error.message : String(error) };
    }
  }
  let inventory = null;
  const cloud = deps.clouds === undefined ? undefined : pickCloud(deps.clouds);
  if (cloud !== undefined) {
    try {
      inventory = await cloud.inventory();
    } catch {
      // Sem o preço de agora, a sugestão da nuvem fica de fora desta vez.
    }
  }
  const snapshot = await readSnapshot(ctx, { plannerOn: deps.planner !== null && plannerAt !== null, inventory, ...(deps.env === undefined ? {} : { env: deps.env }) });
  const { findings, quiet } = evaluate(snapshot);
  const result = await applyFindings(ctx, findings, quiet, plannerAt);
  return { ...result, findings: findings.length, planner };
}
