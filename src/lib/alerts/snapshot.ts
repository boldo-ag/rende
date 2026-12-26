/**
 * A FOTO DA FARM para os alertas (marco 12): o banco lido uma vez, no formato de `rules.ts`. Os jobs que andam
 * (na fila ou renderizando, de render), as placas em cada um, o tempo dos últimos frames, os projetos do Planner,
 * os frames que falham, as torres (a mesma conta dos emails de hoje), a nuvem e as entregas que desistiram.
 *
 * O preço da nuvem vem do estoque do provedor (`inventory`, quando ela está configurada): a sugestão é sempre a
 * 8× RTX 6000 Ada, a melhor por frame.
 */

import { findOffer, type CloudInventory } from '@/lib/cloud/catalog';
import { cloudMaxMachines, LIVE_STATUSES } from '@/lib/cloud/vms';
import type { Ctx } from '@/lib/ctx';
import { DOWN_AFTER_MINUTES } from '@/lib/machines/down-alert';
import { HEALTH_ATTEMPTS, healthSituation } from '@/lib/machines/health-alerts';
import { DEFAULT_RECIPE, RUNS_REDSHIFT } from '@/lib/recipes/store';
import { startOfToday } from '@/lib/timezone';

import type { CloudOffer, SnapJob, SnapMachine, SnapProject, Snapshot } from './rules';

/** A máquina que pega job: ouvida há menos disso. */
const HEARD_MS = 2 * 60_000;
/** Os frames que fazem a média. */
const RECENT_FRAMES = 5;
export const CLOUD_PRODUCT = 'gpu_8x_6000_ada';

const avg = (values: readonly number[]): number | null => (values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length);
const dayOf = (date: Date | null): string | null => (date === null ? null : date.toISOString().slice(0, 10));

/** A média dos últimos frames de cada job (por id). */
async function recentSecPerFrame(ctx: Ctx, jobIds: readonly string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const jobId of jobIds) {
    const rows = await ctx.db.renderedFrame.findMany({ where: { jobId, seconds: { not: null } }, orderBy: { finishedAt: 'desc' }, take: RECENT_FRAMES, select: { seconds: true } });
    const value = avg(rows.flatMap((row) => (row.seconds === null ? [] : [row.seconds])));
    if (value !== null) out.set(jobId, value);
  }
  return out;
}

/** O tempo de frame de outro job do mesmo projeto (o mais novo que tem frame), por projeto. */
async function projectSecPerFrame(ctx: Ctx, codes: readonly string[]): Promise<Map<string, { number: number; seconds: number }>> {
  const out = new Map<string, { number: number; seconds: number }>();
  for (const code of codes) {
    const job = await ctx.db.job.findFirst({ where: { plannerProject: code, kind: 'RENDER', renderedFrames: { some: { seconds: { not: null } } } }, orderBy: { number: 'desc' }, select: { id: true, number: true } });
    if (job === null) continue;
    const seconds = (await recentSecPerFrame(ctx, [job.id])).get(job.id);
    if (seconds !== undefined) out.set(code, { number: job.number, seconds });
  }
  return out;
}

export async function readSnapshot(ctx: Ctx, options: { readonly plannerOn: boolean; readonly inventory?: CloudInventory | null; readonly env?: Readonly<Record<string, string | undefined>> }): Promise<Snapshot> {
  const now = ctx.now;
  const jobs = await ctx.db.job.findMany({
    // A previsão e a sugestão da nuvem são da fila do C4D (etapa 6): um job do Blender não disputa as mesmas placas,
    // e ligar uma máquina de Redshift não o ajuda.
    where: { deletedAt: null, kind: 'RENDER', status: { in: ['QUEUED', 'RENDERING'] }, recipeId: DEFAULT_RECIPE },
    select: {
      id: true,
      number: true,
      name: true,
      status: true,
      priority: true,
      submittedAt: true,
      frameCount: true,
      framesDone: true,
      plannerProject: true,
      tasks: { where: { status: 'RUNNING', kind: 'RENDER', machineId: { not: null } }, select: { id: true } },
    },
  });
  const codes = [...new Set(jobs.flatMap((job) => (job.plannerProject === null ? [] : [job.plannerProject])))];
  const projects = new Map((await ctx.db.plannerProject.findMany({ where: { code: { in: codes } } })).map((row) => [row.code, row]));
  const own = await recentSecPerFrame(ctx, jobs.map((job) => job.id));
  const byProject = await projectSecPerFrame(ctx, codes.filter((code) => jobs.some((job) => job.plannerProject === code && !own.has(job.id))));

  const snapJobs = jobs.map((job): SnapJob => {
    const row = job.plannerProject === null ? undefined : projects.get(job.plannerProject);
    const project: SnapProject | null =
      row === undefined
        ? null
        : { code: row.code, name: row.name, jobCode: row.jobCode, deadline: row.renderDeadline, deadlineLabel: row.deadlineLabel, deliveryLabel: row.deliveryLabel, deliveryDay: dayOf(row.deliveryDate), phaseLabel: row.phaseLabel, phaseEndDay: dayOf(row.phaseEnd) };
    const mine = own.get(job.id) ?? null;
    const fallback = job.plannerProject === null ? undefined : byProject.get(job.plannerProject);
    return {
      id: job.id,
      number: job.number,
      name: job.name,
      status: job.status === 'RENDERING' ? 'RENDERING' : 'QUEUED',
      priority: job.priority,
      submittedAt: job.submittedAt,
      framesLeft: Math.max(0, job.frameCount - job.framesDone),
      framesDone: job.framesDone,
      frameCount: job.frameCount,
      gpusNow: job.tasks.length,
      ownSecPerFrame: mine,
      secPerFrame: mine ?? fallback?.seconds ?? null,
      spfFrom: mine !== null ? { kind: 'job' } : fallback !== undefined ? { kind: 'project', number: fallback.number } : null,
      project,
    };
  });

  const heard = new Date(now.getTime() - HEARD_MS);
  const working = await ctx.db.machine.findMany({ where: { enabled: true, removedAt: null, lastSeenAt: { gte: heard }, ...RUNS_REDSHIFT }, select: { renderLanes: true } });
  const lanes = working.reduce((sum, machine) => sum + Math.max(1, machine.renderLanes), 0);

  const failingTasks = await ctx.db.task.findMany({
    where: { kind: 'RENDER', failures: { gte: 2 }, status: { in: ['QUEUED', 'RUNNING'] }, job: { deletedAt: null, status: { in: ['QUEUED', 'RENDERING'] } } },
    select: { id: true, frameStart: true, failures: true, lastError: true, job: { select: { id: true, number: true, name: true } }, history: { where: { outcome: 'FAILED' }, orderBy: { startedAt: 'desc' }, take: 1, select: { machine: { select: { name: true } } } } },
  });

  const towers = await ctx.db.machine.findMany({ where: { kind: 'TOWER', enabled: true, ownerId: null, removedAt: null }, orderBy: { name: 'asc' }, select: { id: true, name: true, lastSeenAt: true, telemetry: true, telemetryAt: true, attempts: HEALTH_ATTEMPTS } });
  const machines = towers.flatMap((machine): SnapMachine[] => {
    const health = healthSituation(machine, now);
    const silentMs = machine.lastSeenAt === null ? null : now.getTime() - machine.lastSeenAt.getTime();
    const downMinutes = silentMs !== null && silentMs > DOWN_AFTER_MINUTES * 60_000 ? Math.floor(silentMs / 60_000) : null;
    if (downMinutes === null && health.disk === null && health.hot === null && health.failures === null) return [];
    return [{ id: machine.id, name: machine.name, downMinutes, disk: health.disk, hot: health.hot, failures: health.failures }];
  });

  const dayStart = startOfToday(now);
  const vms = await ctx.db.cloudVm.findMany({ where: { OR: [{ status: { in: [...LIVE_STATUSES] } }, { terminatedAt: { gte: dayStart } }] }, select: { id: true, status: true, label: true, centsPerHour: true, createdAt: true, readyAt: true, terminatedAt: true, machine: { select: { name: true } } } });
  const spentTodayCents = vms.reduce((sum, vm) => {
    const from = Math.max(vm.createdAt.getTime(), dayStart.getTime());
    const to = (vm.terminatedAt ?? now).getTime();
    return sum + (to > from ? (vm.centsPerHour * (to - from)) / 3_600_000 : 0);
  }, 0);
  const live = vms.filter((vm) => LIVE_STATUSES.includes(vm.status));
  const found = options.inventory == null ? null : findOffer(options.inventory, CLOUD_PRODUCT);
  const offer: CloudOffer | null = found === null || found.available === 0 || found.cents <= 0 ? null : { product: found.product, label: found.label, centsPerHour: found.cents };

  const failedDeliveries = await ctx.db.delivery.findMany({ where: { status: 'FAILED', job: { deletedAt: null } }, select: { lastError: true, job: { select: { id: true, number: true, name: true } } } });
  const last = await ctx.db.taskAttempt.findFirst({ where: { slot: 'RENDER' }, orderBy: { startedAt: 'desc' }, select: { startedAt: true, finishedAt: true } });

  return {
    now,
    lanes,
    jobs: snapJobs,
    failing: failingTasks.map((task) => ({ taskId: task.id, jobId: task.job.id, jobNumber: task.job.number, jobName: task.job.name, frame: task.frameStart, failures: task.failures, lastError: task.lastError, machine: task.history[0]?.machine?.name ?? null })),
    machines,
    cloud: {
      vms: live.filter((vm) => vm.status === 'READY').map((vm) => ({ id: vm.id, name: vm.machine.name, label: vm.label, centsPerHour: vm.centsPerHour, hoursOn: (now.getTime() - (vm.readyAt ?? vm.createdAt).getTime()) / 3_600_000 })),
      spentTodayCents: Math.round(spentTodayCents),
      offer,
      room: Math.max(0, cloudMaxMachines(options.env) - live.length),
    },
    deliveryFailed: failedDeliveries.map((row) => ({ jobId: row.job.id, number: row.job.number, name: row.job.name, error: row.lastError })),
    lastActivityAt: last === null ? null : (last.finishedAt ?? last.startedAt),
    plannerOn: options.plannerOn,
  };
}
