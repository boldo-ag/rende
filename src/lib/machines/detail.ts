/**
 * A PÁGINA DE UMA MÁQUINA (marco 9, `/machines/[name]`), já no formato da tela: o cabeçalho (status,
 * placas, versões), o estado que o agente manda a cada 30 s (`/api/agent/status`: cada placa com a
 * temperatura, o uso, a memória de vídeo e o consumo; a CPU, a memória, o disco e há quanto tempo está
 * ligada), o que ela está fazendo agora (cada pista), as últimas tentativas (com o erro), as horas do mês
 * e, para o admin, a manutenção: "Update agent", "Restart machine", "Clean cache" e o log do agente.
 *
 * Quem vê a máquina na lista vê a página (`canSeeMachine`); o job pessoal de outra pessoa aparece só como
 * "Personal job". As ações e o log são só do admin.
 */

import { MachineTelemetry } from '@/lib/agent/protocol';
import { agentTiming, type AgentTiming } from '@/lib/agent/timing';
import { can, canSeeJob, canSeeMachine } from '@/lib/auth/permissions';
import { requireUser, type Ctx } from '@/lib/ctx';
import type { AttemptOutcome, MachineKind } from '@/lib/db/types';
import { farmOf } from '@/lib/farm';
import { APP_VERSION } from '@/lib/health';
import { formatDuration } from '@/lib/jobs/frames-view';
import { ago, plural, type Tone } from '@/lib/jobs/labels';
import { frameRangeLabel } from '@/lib/jobs/tasks';
import { monthKeyOf, monthLabel, monthRange, unionHours } from '@/lib/reports/machines';
import { FARM_TIME_ZONE } from '@/lib/timezone';
import { formatBytes } from '@/lib/uploads/progress';

import { DEFAULT_RECIPE } from '@/lib/recipes/store';
import { SELF_UPDATING_OS } from './commands';
import { DISK_LOW_BYTES, GPU_HOT_C } from './health-alerts';
import { MACHINE_STATUS_LABEL, MACHINE_STATUS_TONE, machineStatus } from './status';

const KIND_LABEL: Readonly<Record<MachineKind, string>> = { TOWER: 'Tower', CLOUD: 'Cloud', MAC: 'Mac' };
const OS_LABEL: Readonly<Record<string, string>> = { windows: 'Windows', linux: 'Linux', macos: 'macOS' };

/** O estado mais velho que isso aparece como velho ("from 5 min ago"): o agente manda a cada 30 s. */
export const TELEMETRY_STALE_MS = 2 * 60_000;
/** A placa morna: laranja a partir daqui; vermelha a partir de `GPU_HOT_C` (o alerta). */
export const GPU_WARM_C = 75;
/**
 * O processador esquenta mais que a placa de propósito (o Ryzen trabalha a ~90 °C em carga cheia): laranja a
 * partir de 90 °C, vermelho a partir de 95 °C. Só na tela: o alerta por email é das placas.
 */
export const CPU_WARM_C = 90;
export const CPU_HOT_C = 95;
/** As últimas tentativas da máquina na página. */
export const RECENT_ATTEMPTS = 20;

const OUTCOME_LABEL: Readonly<Record<AttemptOutcome, string>> = {
  RUNNING: 'Running',
  DONE: 'Done',
  FAILED: 'Failed',
  LOST: 'Lost',
  CANCELED: 'Canceled',
  YIELDED: 'Made room',
};

const OUTCOME_TONE: Readonly<Record<AttemptOutcome, Tone>> = {
  RUNNING: 'brand',
  DONE: 'positive',
  FAILED: 'destructive',
  LOST: 'caution',
  CANCELED: 'neutral',
  YIELDED: 'neutral',
};

const CLOCK = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: FARM_TIME_ZONE });
const HOURS = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });

export interface Meter {
  /** De 0 a 1. */
  readonly value: number;
  readonly tone: Tone;
  /** `12.3 / 24 GB`, `38%`. */
  readonly label: string;
}

export interface GpuView {
  readonly index: number;
  readonly name: string;
  /** `71 °C`, ou `—`. */
  readonly temp: string;
  readonly tempTone: Tone;
  readonly usage: Meter | null;
  readonly vram: Meter | null;
  /** `312 W`, ou nulo. */
  readonly power: string | null;
}

export interface MachineHealth {
  /** `just now`, `3 min ago`. */
  readonly at: string;
  /** O agente parou de mandar (mais de 2 min): os números são de antes. */
  readonly stale: boolean;
  readonly gpus: readonly GpuView[];
  readonly driver: string | null;
  /** `temp` e `power` (15/10/2026): do LibreHardwareMonitor da torre; nulos sem ele. */
  readonly cpu: { readonly model: string | null; readonly cores: number; readonly usage: Meter | null; readonly temp: string | null; readonly tempTone: Tone; readonly power: string | null };
  readonly memory: Meter | null;
  /** `C:\Rende`, `850 GB free of 1.8 TB`; `low`: abaixo do alerta (30 GB). */
  readonly disk: { readonly path: string; readonly meter: Meter | null; readonly free: string | null; readonly low: boolean };
  /** `3 days 4 h`, ou nulo. */
  readonly uptime: string | null;
}

export interface DoingRow {
  readonly key: string;
  readonly jobNumber: number | null;
  /** `#12 · frames 21-30`, `#14 · reading the scene`, `Personal job`. */
  readonly label: string;
  /** `GPU 1` com duas pistas, ou nulo. */
  readonly lane: string | null;
  /** `for 12 min 30 s`. */
  readonly since: string;
}

export interface AttemptRow {
  readonly id: string;
  readonly jobNumber: number | null;
  /** `#12 · CENA04` (ou `Personal job`). */
  readonly job: string;
  /** `Frames 21-30`, `Scene analysis`. */
  readonly what: string;
  readonly outcome: string;
  readonly tone: Tone;
  /** `12 min 30 s`, ou `—` na que roda. */
  readonly duration: string;
  /** `Oct 15, 9:42 AM`. */
  readonly when: string;
  readonly frames: number;
  readonly error: string | null;
}

export interface MachineMaintenance {
  /** "Update agent": nulo onde o agente não se atualiza sozinho (o Mac). */
  readonly update: { readonly pending: boolean; readonly available: boolean } | null;
  /** "Restart machine": nulo onde o agente não reinicia o computador. */
  readonly restart: { readonly pending: boolean } | null;
  /** "Clean cache": o pedido esperando e a última limpeza (`Freed 120 GB · 5 min ago`). */
  readonly clean: { readonly pending: boolean; readonly last: string | null };
  /** "Show agent log": o pedido esperando e o fim do log, quando veio. */
  readonly log: { readonly pending: boolean; readonly text: string | null; readonly at: string | null };
  /** O agente desta máquina ainda não manda o estado (antes da 0.14.0): só o "Update agent" funciona. */
  readonly needsUpdate: boolean;
}

export interface MachineDetail {
  readonly id: string;
  readonly name: string;
  /** `Tower · Windows · rented from Luiz`. */
  readonly subtitle: string;
  readonly statusLabel: string;
  readonly tone: Tone;
  readonly enabled: boolean;
  readonly gpus: string;
  readonly lanes: number;
  readonly agentVersion: string;
  readonly c4dVersion: string;
  readonly lastSeen: string;
  readonly health: MachineHealth | null;
  readonly doing: readonly DoingRow[];
  readonly recent: readonly AttemptRow[];
  /** `October 2026`, `12.4 h`, os frames. */
  readonly month: { readonly label: string; readonly hours: string; readonly frames: number };
  readonly maintenance: MachineMaintenance | null;
  /**
   * Os renderizadores da máquina (21/12/2026, só admin): as receitas que o agente diz que roda, cada uma com o
   * switch (a máquina pega tarefa de job com ela) e a versão do programa (`null`: o agente não disse).
   * Nulo para quem não é admin.
   */
  readonly renderers: readonly MachineRenderer[] | null;
  /** A página se atualiza a cada 5 s: a máquina viva, ou um pedido esperando. */
  readonly active: boolean;
}

export interface MachineRenderer {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly version: string | null;
  /** O agente disse que roda (no `hello`). Falso: o admin ligou antes. */
  readonly seen: boolean;
}

/** O uso (placa, CPU): sempre na cor da marca — a placa a 98% está trabalhando, não com problema. */
function percentMeter(pct: number | null): Meter | null {
  if (pct === null) return null;
  return { value: Math.min(1, Math.max(0, pct / 100)), tone: 'brand', label: `${Math.round(pct)}%` };
}

function sizeMeter(used: number, total: number, unit: 'MB' | 'bytes'): Meter | null {
  if (total <= 0) return null;
  const bytes = unit === 'MB' ? 1024 * 1024 : 1;
  const value = Math.min(1, Math.max(0, used / total));
  return { value, tone: value >= 0.9 ? 'caution' : 'brand', label: `${formatBytes(used * bytes)} / ${formatBytes(total * bytes)}` };
}

/** `3 days 4 h`, `5 h 12 min`, `14 min`. */
export function uptimeLabel(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ${String(minutes % 60).padStart(2, '0')} min`;
  return `${Math.floor(hours / 24)} days ${hours % 24} h`;
}

/** A cor da temperatura da placa: a do texto até 75 °C, laranja a partir daí, vermelha a partir de 85 °C (o alerta). */
export function tempTone(tempC: number | null): Tone {
  if (tempC === null) return 'neutral';
  if (tempC >= GPU_HOT_C) return 'destructive';
  return tempC >= GPU_WARM_C ? 'caution' : 'neutral';
}

/** A cor da temperatura do processador: laranja a partir de 90 °C, vermelha a partir de 95 °C. */
export function cpuTempTone(tempC: number | null): Tone {
  if (tempC === null) return 'neutral';
  if (tempC >= CPU_HOT_C) return 'destructive';
  return tempC >= CPU_WARM_C ? 'caution' : 'neutral';
}

/** O estado que o agente mandou, no formato da tela. Nulo: nunca mandou, ou veio estragado. */
export function healthView(raw: unknown, at: Date | null, now: Date): MachineHealth | null {
  if (at === null) return null;
  const parsed = MachineTelemetry.safeParse(raw);
  if (!parsed.success) return null;
  const telemetry = parsed.data;
  const { disk } = telemetry;
  const used = disk.totalBytes !== null && disk.freeBytes !== null ? disk.totalBytes - disk.freeBytes : null;
  const low = disk.freeBytes !== null && disk.freeBytes < DISK_LOW_BYTES;
  const diskMeter = used === null || disk.totalBytes === null ? null : sizeMeter(used, disk.totalBytes, 'bytes');
  return {
    at: ago(at, now),
    stale: now.getTime() - at.getTime() > TELEMETRY_STALE_MS,
    gpus: telemetry.gpus.map((gpu) => ({
      index: gpu.index,
      name: gpu.name,
      temp: gpu.tempC === null ? '—' : `${Math.round(gpu.tempC)} °C`,
      tempTone: tempTone(gpu.tempC),
      usage: percentMeter(gpu.utilPct),
      vram: gpu.memUsedMB === null || gpu.memTotalMB === null ? null : sizeMeter(gpu.memUsedMB, gpu.memTotalMB, 'MB'),
      power: gpu.powerW === null ? null : `${Math.round(gpu.powerW)} W`,
    })),
    driver: telemetry.gpus.find((gpu) => gpu.driver !== null)?.driver ?? null,
    cpu: {
      model: telemetry.cpu.model,
      cores: telemetry.cpu.cores,
      usage: percentMeter(telemetry.cpu.usagePct),
      temp: telemetry.cpu.tempC == null ? null : `${Math.round(telemetry.cpu.tempC)} °C`,
      tempTone: cpuTempTone(telemetry.cpu.tempC ?? null),
      power: telemetry.cpu.powerW == null ? null : `${Math.round(telemetry.cpu.powerW)} W`,
    },
    memory: sizeMeter(telemetry.memory.totalMB - telemetry.memory.freeMB, telemetry.memory.totalMB, 'MB'),
    disk: {
      path: disk.path,
      meter: diskMeter === null ? null : { ...diskMeter, tone: low ? 'destructive' : diskMeter.tone },
      free: disk.freeBytes === null ? null : `${formatBytes(disk.freeBytes)} free${disk.totalBytes === null ? '' : ` of ${formatBytes(disk.totalBytes)}`}`,
      low,
    },
    uptime: telemetry.uptimeSeconds === null ? null : uptimeLabel(telemetry.uptimeSeconds),
  };
}

function gpusLabel(count: number | null, names: readonly string[]): string {
  if (names.length === 0) return count === null || count === 0 ? '—' : `${count} GPU${count === 1 ? '' : 's'}`;
  const distinct = [...new Set(names)];
  return distinct.length === 1 ? `${names.length} × ${distinct[0]}` : names.join(', ');
}

/** A página de uma máquina, pelo nome. Nulo: não existe, foi apagada ou quem olha não a vê. */
export async function getMachineDetail(ctx: Ctx, input: { readonly name: string }, timing: AgentTiming = agentTiming()): Promise<MachineDetail | null> {
  const viewer = requireUser(ctx);
  const machine = await ctx.db.machine.findUnique({
    where: { name: input.name },
    include: { owner: { select: { name: true, email: true } }, recipes: { include: { recipe: { select: { name: true } } }, orderBy: { recipeId: 'asc' } } },
  });
  if (machine === null || machine.removedAt !== null || !canSeeMachine(viewer, machine)) return null;
  const canManage = can(viewer.role, 'machine:manage');
  const month = monthRange(monthKeyOf(ctx.now));

  const [running, recentRows, monthRows] = await Promise.all([
    ctx.db.taskAttempt.findMany({
      where: { machineId: machine.id, outcome: 'RUNNING' },
      orderBy: [{ slot: 'asc' }, { lane: 'asc' }],
      select: {
        id: true,
        slot: true,
        lane: true,
        startedAt: true,
        task: { select: { kind: true, frameStart: true, frameEnd: true, frameStep: true, job: { select: { number: true, ownerId: true, billing: true } } } },
      },
    }),
    ctx.db.taskAttempt.findMany({
      where: { machineId: machine.id },
      orderBy: { startedAt: 'desc' },
      take: RECENT_ATTEMPTS,
      select: {
        id: true,
        outcome: true,
        error: true,
        framesDone: true,
        startedAt: true,
        finishedAt: true,
        task: { select: { kind: true, frameStart: true, frameEnd: true, frameStep: true, job: { select: { number: true, name: true, ownerId: true, billing: true } } } },
      },
    }),
    ctx.db.taskAttempt.findMany({
      where: { machineId: machine.id, slot: 'RENDER', task: { kind: 'RENDER' }, startedAt: { lt: month.end }, OR: [{ finishedAt: null }, { finishedAt: { gt: month.start } }] },
      select: { startedAt: true, finishedAt: true, framesDone: true },
    }),
  ]);

  const status = machineStatus(machine, running.length > 0, ctx.now, timing.leaseSeconds);
  const lanes = machine.renderLanes > 1;
  const doing = running.map((attempt): DoingRow => {
    const { task } = attempt;
    const hidden = !canSeeJob(viewer, task.job);
    const what = task.kind === 'PROBE' || task.frameStart === null || task.frameEnd === null ? 'reading the scene' : `frames ${frameRangeLabel(task.frameStart, task.frameEnd, task.frameStep ?? 1)}`;
    return {
      key: attempt.id,
      jobNumber: hidden ? null : task.job.number,
      label: hidden ? 'Personal job' : `#${task.job.number} · ${what}`,
      lane: attempt.slot === 'RENDER' && lanes ? `GPU ${attempt.lane}` : null,
      since: `for ${formatDuration((ctx.now.getTime() - attempt.startedAt.getTime()) / 1000)}`,
    };
  });
  const recent = recentRows.map((attempt): AttemptRow => {
    const { task } = attempt;
    const hidden = !canSeeJob(viewer, task.job);
    return {
      id: attempt.id,
      jobNumber: hidden ? null : task.job.number,
      job: hidden ? 'Personal job' : `#${task.job.number} · ${task.job.name}`,
      what:
        task.kind === 'PROBE' || task.frameStart === null || task.frameEnd === null
          ? 'Scene analysis'
          : `${task.frameStart === task.frameEnd ? 'Frame' : 'Frames'} ${frameRangeLabel(task.frameStart, task.frameEnd, task.frameStep ?? 1)}`,
      outcome: OUTCOME_LABEL[attempt.outcome],
      tone: OUTCOME_TONE[attempt.outcome],
      duration: attempt.finishedAt === null ? '—' : formatDuration((attempt.finishedAt.getTime() - attempt.startedAt.getTime()) / 1000),
      when: CLOCK.format(attempt.startedAt),
      frames: attempt.framesDone,
      error: hidden ? null : attempt.error,
    };
  });
  // As horas do mês: o relógio com alguma pista renderizando (como o relatório), a que roda até agora.
  const clip = (date: Date): number => Math.min(month.end.getTime(), Math.max(month.start.getTime(), date.getTime()));
  const hours = unionHours(monthRows.map((attempt) => [clip(attempt.startedAt), clip(attempt.finishedAt ?? ctx.now)] as const));
  const frames = monthRows.reduce((sum, attempt) => sum + attempt.framesDone, 0);

  const selfUpdating = machine.os !== null && SELF_UPDATING_OS.includes(machine.os);
  const maintenance: MachineMaintenance | null = canManage
    ? {
        update: selfUpdating ? { pending: machine.updateRequestedAt !== null, available: machine.agentVersion !== APP_VERSION } : null,
        restart: selfUpdating ? { pending: machine.restartRequestedAt !== null } : null,
        clean: {
          pending: machine.cleanRequestedAt !== null,
          last: machine.cleanedAt === null ? null : `Freed ${formatBytes(Number(machine.cleanedBytes ?? 0))} · ${ago(machine.cleanedAt, ctx.now)}`,
        },
        log: { pending: machine.logRequestedAt !== null, text: machine.logTail, at: machine.logAt === null ? null : CLOCK.format(machine.logAt) },
        needsUpdate: machine.telemetryAt === null,
      }
    : null;
  const pending = maintenance !== null && (maintenance.update?.pending === true || maintenance.restart?.pending === true || maintenance.clean.pending || maintenance.log.pending);
  const owner = machine.owner === null ? null : machine.ownerId === viewer.id ? 'you' : (machine.owner.name ?? machine.owner.email);

  return {
    id: machine.id,
    name: machine.name,
    subtitle: [KIND_LABEL[machine.kind], machine.os === null ? null : (OS_LABEL[machine.os] ?? machine.os), owner === null || !farmOf().rentals ? null : `rented from ${owner}`].filter((part) => part !== null).join(' · '),
    statusLabel: MACHINE_STATUS_LABEL[status],
    tone: MACHINE_STATUS_TONE[status],
    enabled: machine.enabled,
    gpus: gpusLabel(machine.gpuCount, machine.gpuNames),
    lanes: machine.renderLanes,
    agentVersion: machine.agentVersion ?? '—',
    // O Redshift junto (13/11/2026): um job nunca mistura duas versões, e a tela mostra a de cada máquina.
    c4dVersion: machine.redshiftVersion === null ? (machine.c4dVersion ?? '—') : `${machine.c4dVersion ?? '—'} · Redshift ${machine.redshiftVersion}`,
    lastSeen: ago(machine.lastSeenAt, ctx.now),
    health: healthView(machine.telemetry, machine.telemetryAt, ctx.now),
    doing,
    recent,
    month: { label: monthLabel(month.key), hours: `${HOURS.format(hours)} h`, frames },
    maintenance,
    renderers: canManage
      ? machine.recipes.map((row) => ({
          id: row.recipeId,
          name: row.recipe.name,
          enabled: row.enabled,
          // A versão do programa: a do Redshift vem do `hello` (a de cada receita, na etapa 5).
          version: row.recipeId === DEFAULT_RECIPE ? machine.redshiftVersion : null,
          seen: row.seenAt !== null,
        }))
      : null,
    active: status === 'RENDERING' || status === 'IDLE' || pending || (machine.lastSeenAt !== null && ctx.now.getTime() - machine.lastSeenAt.getTime() < TELEMETRY_STALE_MS),
  };
}

/** `3 frames`, para a linha da tentativa. */
export function framesLabel(count: number): string {
  return count === 0 ? '' : plural(count, 'frame');
}
