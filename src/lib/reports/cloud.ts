/**
 * O CUSTO DA NUVEM (10/11/2026, `/reports?tab=cloud` e a ferramenta `cloud_costs` do MCP): quanto as VMs
 * custaram num mês, quanto desse dinheiro virou render e qual máquina compensa — para decidir quando ligar
 * nuvem e quando vale mais uma torre. Só o admin vê.
 *
 * DE ONDE VEM:
 *   gasto          cada `CloudVm`, o preço por hora da hora em que ligou × o tempo ligada (`createdAt` até
 *                  `terminatedAt`, ou agora), cortado no mês (São Paulo). O mesmo `vmCostCents` da tela de
 *                  Machines. É estimativa: a fatura é a do provedor.
 *   render         os frames gravados (`RenderedFrame`) da máquina dentro da janela da VM: os segundos de
 *                  cada frame × as placas da pista. "Rendering" = horas de placa renderizando ÷ (horas
 *                  ligada × placas). O resto foi pago com placa parada: a subida (~6 min), baixar a cena,
 *                  a análise, a espera.
 *   velocidade     por placa, comparada à RTX 6000 Ada (1,00), nos jobs que rodaram nas duas ao mesmo
 *                  tempo (≥ 5 frames de cada, ≥ 3 jobs), dos últimos 120 dias. A cena muda tudo: só o mesmo
 *                  job compara. As torres entram pela placa delas (RTX 4090).
 *   custo real     o que foi pago ÷ as horas de placa que renderizaram, corrigido pela velocidade: o preço
 *                  de uma hora de "RTX 6000 Ada renderizando". É o número que compara máquina com máquina.
 *   torre          o valor do locador (R$ por hora de placa, `gpuHourRate`; sem nenhum, o do marco 7,
 *                  R$ 1,5000 = R$ 2.160 por 2 placas no mês cheio), em dólar a R$ 5,30.
 *
 * O cálculo (`summarizeCloud`, `speedIndex`) é puro: o teste monta as VMs e os frames na mão. A leitura
 * (`cloudReport`) só junta as linhas.
 */

import { z } from 'zod';

import { can } from '@/lib/auth/permissions';
import { CLOUD_PROVIDER_LABEL, type CloudProviderName } from '@/lib/cloud/provider';
import { requireUser, type Ctx } from '@/lib/ctx';
import { ForbiddenError } from '@/lib/errors';
import { farmOf } from '@/lib/farm';

import { monthKeyOf, monthLabel, monthRange, shiftMonth, type MonthRange } from './machines';

// ─────────────────────────────── As constantes ───────────────────────────────

/** O câmbio do relatório: quantos reais vale um dólar. */
export const BRL_PER_USD = 5.3;

/** O valor do locador do marco 7: R$ 2.160 por 2 placas no mês cheio. */
export const DEFAULT_TOWER_RATE_BRL = 1.5;

/** A placa que vale 1,00. */
export const BASE_MODEL = 'RTX 6000 Ada';

/** A placa das torres de hoje (a TOWER-01 e a TOWER-02). */
export const TOWER_MODEL = 'RTX 4090';

/** Um mês de torre: 30 dias × 24 h × 2 placas. */
const TOWER_GPU_HOURS_PER_MONTH = 30 * 24 * 2;

/** Abaixo disso de horas de placa renderizando, o número do tipo não diz nada. */
const MIN_RENDER_GPU_HOURS = 2;

/** A velocidade: frames de cada placa num job, e jobs em comum. */
const MIN_FRAMES_PER_JOB = 5;
const MIN_SHARED_JOBS = 3;

/** A janela da velocidade. */
export const SPEED_WINDOW_DAYS = 120;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const SAO_PAULO_OFFSET_MS = 3 * HOUR_MS;

// ─────────────────────────────── A velocidade ───────────────────────────────

/** `NVIDIA GeForce RTX 4090` → `RTX 4090`; `4× RTX 6000 Ada` → `RTX 6000 Ada`. */
export function gpuModel(name: string): string {
  return name
    .replace(/^\d+\s*×\s*/u, '')
    .replace(/^NVIDIA\s+/iu, '')
    .replace(/^GeForce\s+/iu, '')
    .replace(/\s+Generation$/iu, '')
    .trim();
}

export interface SpeedSample {
  readonly jobId: string;
  readonly model: string;
  readonly frames: number;
  readonly seconds: number;
}

export interface Speed {
  /** 1,00 = uma RTX 6000 Ada. Nulo: poucos jobs em comum. */
  readonly speed: number | null;
  readonly jobs: number;
}

/**
 * A velocidade de cada placa contra a RTX 6000 Ada: a média geométrica, nos jobs em comum, de (segundos por
 * frame na 6000 Ada ÷ segundos por frame nela). As amostras de um mesmo job e placa se somam.
 */
export function speedIndex(samples: readonly SpeedSample[]): ReadonlyMap<string, Speed> {
  const perJob = new Map<string, Map<string, { frames: number; seconds: number }>>();
  for (const sample of samples) {
    if (sample.frames <= 0 || sample.seconds <= 0) continue;
    const models = perJob.get(sample.jobId) ?? new Map<string, { frames: number; seconds: number }>();
    const acc = models.get(sample.model) ?? { frames: 0, seconds: 0 };
    acc.frames += sample.frames;
    acc.seconds += sample.seconds;
    models.set(sample.model, acc);
    perJob.set(sample.jobId, models);
  }
  const logs = new Map<string, number[]>();
  let baseJobs = 0;
  for (const models of perJob.values()) {
    const base = models.get(BASE_MODEL);
    if (base === undefined || base.frames < MIN_FRAMES_PER_JOB) continue;
    baseJobs += 1;
    const baseAvg = base.seconds / base.frames;
    for (const [model, acc] of models) {
      if (model === BASE_MODEL || acc.frames < MIN_FRAMES_PER_JOB) continue;
      const list = logs.get(model) ?? [];
      list.push(Math.log(baseAvg / (acc.seconds / acc.frames)));
      logs.set(model, list);
    }
  }
  const out = new Map<string, Speed>([[BASE_MODEL, { speed: 1, jobs: baseJobs }]]);
  for (const [model, list] of logs) {
    const mean = list.reduce((sum, value) => sum + value, 0) / list.length;
    out.set(model, { speed: list.length >= MIN_SHARED_JOBS ? Math.round(Math.exp(mean) * 100) / 100 : null, jobs: list.length });
  }
  return out;
}

// ─────────────────────────────── O cálculo ───────────────────────────────

export interface CloudVmInput {
  readonly id: string;
  readonly machineId: string;
  readonly machineName: string;
  readonly provider: string;
  /** `4× RTX 6000 Ada`. */
  readonly label: string;
  readonly gpuCount: number;
  /** As placas de cada pista (na nuvem, 1). */
  readonly gpusPerLane: number;
  readonly centsPerHour: number;
  readonly createdAt: Date;
  readonly readyAt: Date | null;
  readonly terminatedAt: Date | null;
  readonly on: boolean;
}

export interface CloudFrameInput {
  readonly machineId: string;
  readonly jobNumber: number;
  readonly seconds: number | null;
  readonly finishedAt: Date;
}

export type Verdict = 'best' | 'good' | 'ok' | 'expensive' | 'unmeasured' | 'few' | 'never';

export interface CloudVmRow {
  readonly id: string;
  readonly name: string;
  readonly label: string;
  readonly provider: string;
  readonly gpuCount: number;
  readonly centsPerHour: number;
  readonly startedAt: Date;
  /** As horas ligada dentro do mês. */
  readonly hours: number;
  /** Da criação ao "pronta"; nulo: nunca ficou pronta. */
  readonly setupMinutes: number | null;
  readonly frames: number;
  readonly renderGpuHours: number;
  /** 0 a 1. */
  readonly use: number;
  readonly costUsd: number;
  readonly jobs: readonly number[];
  readonly on: boolean;
}

export interface CloudTypeRow {
  readonly label: string;
  readonly model: string;
  readonly provider: string;
  readonly vms: number;
  readonly hours: number;
  readonly frames: number;
  readonly renderGpuHours: number;
  readonly use: number;
  readonly costUsd: number;
  readonly speed: number | null;
  readonly speedJobs: number;
  /** US$ por hora de placa renderizando, corrigido pela velocidade (sem velocidade: sem correção). */
  readonly realCostUsd: number | null;
  readonly verdict: Verdict;
}

export interface CloudSummary {
  readonly totals: {
    readonly costUsd: number;
    readonly costBrl: number;
    readonly vms: number;
    readonly hours: number;
    readonly frames: number;
    readonly renderGpuHours: number;
    readonly use: number;
    /** O que foi pago com placa parada. */
    readonly idleUsd: number;
    /** O que foi pago enquanto a VM subia. */
    readonly setupUsd: number;
    readonly neverRenderedVms: number;
    readonly neverRenderedUsd: number;
    readonly realCostUsd: number | null;
    readonly costPerFrameUsd: number | null;
  };
  readonly daily: readonly { readonly day: string; readonly costUsd: number }[];
  readonly types: readonly CloudTypeRow[];
  readonly vms: readonly CloudVmRow[];
  readonly running: readonly CloudVmRow[];
  readonly tower: {
    readonly rateBrl: number;
    /** O valor veio de uma máquina alugada (e não do padrão do marco 7). */
    readonly fromLessor: boolean;
    readonly rateUsd: number;
    readonly speed: number | null;
    readonly realCostUsd: number;
  };
  readonly compare: {
    /** Uma torre de 2 placas, o mês inteiro, pelo valor do locador. */
    readonly towerMonthBrl: number;
    /** O gasto do mês em torres alugadas o mês inteiro. */
    readonly towers: number;
    /** As mesmas horas renderizando, em torre alugada. */
    readonly sameWorkBrl: number;
    readonly savingsBrl: number;
    /** Acima disso de horas de placa na nuvem por mês, uma torre o mês inteiro sai mais barata. */
    readonly breakEvenGpuHours: number | null;
  };
}

export interface SummarizeInput {
  readonly range: MonthRange;
  readonly now: Date;
  readonly vms: readonly CloudVmInput[];
  readonly frames: readonly CloudFrameInput[];
  readonly speeds: ReadonlyMap<string, Speed>;
  readonly towerRateBrl: number;
  readonly towerFromLessor: boolean;
}

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** `2026-10-23`, o dia de São Paulo de um instante. */
function dayKey(ms: number): string {
  return new Date(ms - SAO_PAULO_OFFSET_MS).toISOString().slice(0, 10);
}

/** O dinheiro da VM em cada dia (de São Paulo) do intervalo. */
function spreadByDay(from: number, to: number, centsPerHour: number, into: Map<string, number>): void {
  let cursor = from;
  while (cursor < to) {
    const local = cursor - SAO_PAULO_OFFSET_MS;
    const nextDay = Math.floor(local / DAY_MS) * DAY_MS + DAY_MS + SAO_PAULO_OFFSET_MS;
    const end = Math.min(nextDay, to);
    const key = dayKey(cursor);
    into.set(key, (into.get(key) ?? 0) + ((end - cursor) / HOUR_MS) * (centsPerHour / 100));
    cursor = end;
  }
}

/** O veredito de cada tipo: o mais barato por hora real ganha, e os outros pela distância dele. */
function verdicts(rows: readonly Omit<CloudTypeRow, 'verdict'>[]): CloudTypeRow[] {
  const measured = rows.filter((row) => row.frames > 0 && row.renderGpuHours >= MIN_RENDER_GPU_HOURS && row.speed !== null && row.realCostUsd !== null);
  const best = measured.length === 0 ? null : Math.min(...measured.map((row) => row.realCostUsd ?? Infinity));
  return rows.map((row): CloudTypeRow => {
    let verdict: Verdict;
    if (row.frames === 0) verdict = 'never';
    else if (row.renderGpuHours < MIN_RENDER_GPU_HOURS) verdict = 'few';
    else if (row.speed === null || row.realCostUsd === null || best === null) verdict = 'unmeasured';
    else if (row.realCostUsd <= best * 1.0001) verdict = 'best';
    else if (row.realCostUsd <= best * 1.15) verdict = 'good';
    else if (row.realCostUsd <= best * 1.4) verdict = 'ok';
    else verdict = 'expensive';
    return { ...row, verdict };
  });
}

/** O mês da nuvem, a partir das VMs e dos frames (o filtro de provedor já aplicado nas VMs). */
export function summarizeCloud(input: SummarizeInput): CloudSummary {
  const from = input.range.start.getTime();
  const to = Math.min(input.range.end.getTime(), input.now.getTime());
  const framesByMachine = new Map<string, CloudFrameInput[]>();
  for (const frame of input.frames) {
    const list = framesByMachine.get(frame.machineId) ?? [];
    list.push(frame);
    framesByMachine.set(frame.machineId, list);
  }
  const daily = new Map<string, number>();

  const rows: CloudVmRow[] = [];
  let setupUsd = 0;
  for (const vm of input.vms) {
    const vmStart = vm.createdAt.getTime();
    const vmEnd = (vm.terminatedAt ?? input.now).getTime();
    const start = Math.max(vmStart, from);
    const end = Math.min(vmEnd, to);
    if (end <= start) continue;
    const hours = (end - start) / HOUR_MS;
    const costUsd = hours * (vm.centsPerHour / 100);
    spreadByDay(start, end, vm.centsPerHour, daily);
    if (vmStart >= from) setupUsd += ((Math.min((vm.readyAt ?? vm.terminatedAt ?? input.now).getTime(), vmEnd) - vmStart) / HOUR_MS) * (vm.centsPerHour / 100);

    let frames = 0;
    let seconds = 0;
    const jobs = new Set<number>();
    for (const frame of framesByMachine.get(vm.machineId) ?? []) {
      const at = frame.finishedAt.getTime();
      if (at < Math.max(vmStart, from) || at > Math.min(vmEnd, to)) continue;
      frames += 1;
      seconds += frame.seconds ?? 0;
      jobs.add(frame.jobNumber);
    }
    const renderGpuHours = (seconds / 3600) * vm.gpusPerLane;
    const use = hours * vm.gpuCount === 0 ? 0 : Math.min(1, renderGpuHours / (hours * vm.gpuCount));
    rows.push({
      id: vm.id,
      name: vm.machineName,
      label: vm.label,
      provider: vm.provider,
      gpuCount: vm.gpuCount,
      centsPerHour: vm.centsPerHour,
      startedAt: vm.createdAt,
      hours,
      setupMinutes: vm.readyAt === null ? null : Math.round((vm.readyAt.getTime() - vmStart) / 60_000),
      frames,
      renderGpuHours,
      use,
      costUsd,
      jobs: [...jobs].sort((a, b) => a - b),
      on: vm.on,
    });
  }
  rows.sort((a, b) => b.costUsd - a.costUsd);

  // Os tipos: a mesma placa e o mesmo provedor.
  const groups = new Map<string, CloudVmRow[]>();
  for (const row of rows) {
    const key = `${row.label} ${row.provider}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const typeRows = [...groups.values()].map((list): Omit<CloudTypeRow, 'verdict'> => {
    const first = list[0] as CloudVmRow;
    const model = gpuModel(first.label);
    const speed = input.speeds.get(model) ?? { speed: null, jobs: 0 };
    const hours = list.reduce((sum, row) => sum + row.hours, 0);
    const gpuHours = list.reduce((sum, row) => sum + row.hours * row.gpuCount, 0);
    const renderGpuHours = list.reduce((sum, row) => sum + row.renderGpuHours, 0);
    const costUsd = list.reduce((sum, row) => sum + row.costUsd, 0);
    const effective = renderGpuHours * (speed.speed ?? 1);
    return {
      label: first.label,
      model,
      provider: first.provider,
      vms: list.length,
      hours,
      frames: list.reduce((sum, row) => sum + row.frames, 0),
      renderGpuHours,
      use: gpuHours === 0 ? 0 : Math.min(1, renderGpuHours / gpuHours),
      costUsd,
      speed: speed.speed,
      speedJobs: speed.jobs,
      realCostUsd: effective === 0 ? null : costUsd / effective,
    };
  });
  const types = verdicts(typeRows).sort((a, b) => b.costUsd - a.costUsd);

  const costUsd = rows.reduce((sum, row) => sum + row.costUsd, 0);
  const renderGpuHours = rows.reduce((sum, row) => sum + row.renderGpuHours, 0);
  const paidGpuHours = rows.reduce((sum, row) => sum + row.hours * row.gpuCount, 0);
  const effective = types.reduce((sum, row) => sum + row.renderGpuHours * (row.speed ?? 1), 0);
  const frames = rows.reduce((sum, row) => sum + row.frames, 0);
  const never = rows.filter((row) => row.frames === 0 && !row.on);

  const rateUsd = input.towerRateBrl / BRL_PER_USD;
  const towerSpeed = input.speeds.get(TOWER_MODEL)?.speed ?? null;
  const towerReal = rateUsd / (towerSpeed ?? 1);
  const towerMonthBrl = input.towerRateBrl * TOWER_GPU_HOURS_PER_MONTH;
  const costBrl = costUsd * BRL_PER_USD;
  const sameWorkBrl = (effective / (towerSpeed ?? 1)) * input.towerRateBrl;
  const realCostUsd = effective === 0 ? null : costUsd / effective;

  // Os dias do mês até hoje, com zero onde não houve nuvem.
  const days: { day: string; costUsd: number }[] = [];
  for (let cursor = from; cursor < to; cursor += DAY_MS) {
    const key = dayKey(cursor);
    days.push({ day: key, costUsd: round(daily.get(key) ?? 0) });
  }

  return {
    totals: {
      costUsd: round(costUsd),
      costBrl: round(costBrl),
      vms: rows.length,
      hours: round(rows.reduce((sum, row) => sum + row.hours, 0), 1),
      frames,
      renderGpuHours: round(renderGpuHours, 1),
      use: paidGpuHours === 0 ? 0 : round(Math.min(1, renderGpuHours / paidGpuHours), 3),
      idleUsd: round(rows.reduce((sum, row) => sum + row.costUsd * (1 - row.use), 0)),
      setupUsd: round(setupUsd),
      neverRenderedVms: never.length,
      neverRenderedUsd: round(never.reduce((sum, row) => sum + row.costUsd, 0)),
      realCostUsd: realCostUsd === null ? null : round(realCostUsd),
      costPerFrameUsd: frames === 0 ? null : round(costUsd / frames, 3),
    },
    daily: days,
    types,
    vms: rows,
    running: rows.filter((row) => row.on),
    tower: { rateBrl: input.towerRateBrl, fromLessor: input.towerFromLessor, rateUsd: round(rateUsd, 3), speed: towerSpeed, realCostUsd: round(towerReal, 3) },
    compare: {
      towerMonthBrl: round(towerMonthBrl),
      towers: towerMonthBrl === 0 ? 0 : round(costBrl / towerMonthBrl, 1),
      sameWorkBrl: round(sameWorkBrl),
      savingsBrl: round(costBrl - sameWorkBrl),
      breakEvenGpuHours: realCostUsd === null ? null : Math.round(towerMonthBrl / (realCostUsd * BRL_PER_USD)),
    },
  };
}

// ─────────────────────────────── A leitura ───────────────────────────────

export const CloudProviderFilter = z.enum(['all', 'massed', 'shadeform']);
export type CloudProviderFilter = z.infer<typeof CloudProviderFilter>;

export const CloudReportInput = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/u).optional(),
  provider: CloudProviderFilter.optional(),
});

export interface CloudReport extends CloudSummary {
  readonly month: MonthRange;
  readonly label: string;
  readonly previous: string;
  readonly next: string | null;
  readonly provider: CloudProviderFilter;
  readonly brlPerUsd: number;
}

/** O relatório da nuvem do mês. Só o admin. */
export async function cloudReport(ctx: Ctx, input: unknown): Promise<CloudReport> {
  const viewer = requireUser(ctx);
  if (!can(viewer.role, 'machine:manage')) throw new ForbiddenError('Only admins see the cloud costs.');
  const parsed = CloudReportInput.safeParse(input ?? {});
  const current = monthKeyOf(ctx.now);
  const wanted = parsed.success ? parsed.data.month : undefined;
  const key = wanted !== undefined && wanted <= current ? wanted : current;
  const provider: CloudProviderFilter = parsed.success ? (parsed.data.provider ?? 'all') : 'all';
  const month = monthRange(key);
  const speedFrom = new Date(Math.min(month.end.getTime(), ctx.now.getTime()) - SPEED_WINDOW_DAYS * DAY_MS);

  // As VMs do mês (as do provedor pedido) e as da janela da velocidade (todas).
  const vmRows = await ctx.db.cloudVm.findMany({
    where: { createdAt: { lt: month.end }, OR: [{ terminatedAt: null }, { terminatedAt: { gt: speedFrom < month.start ? speedFrom : month.start } }] },
    select: {
      id: true,
      machineId: true,
      provider: true,
      label: true,
      gpuCount: true,
      centsPerHour: true,
      createdAt: true,
      readyAt: true,
      terminatedAt: true,
      status: true,
      machine: { select: { name: true } },
    },
    orderBy: { createdAt: 'asc' },
  });
  const vms = vmRows.map(
    (vm): CloudVmInput => ({
      id: vm.id,
      machineId: vm.machineId,
      machineName: vm.machine.name,
      provider: vm.provider,
      label: vm.label,
      gpuCount: vm.gpuCount,
      // Na nuvem, uma pista por placa, sempre (o script da VM). Não dá para ler da máquina: as pistas de
      // hoje são as da última VM, e a CLOUD-01 já foi 8× e hoje é 4×.
      gpusPerLane: 1,
      centsPerHour: vm.centsPerHour,
      createdAt: vm.createdAt,
      readyAt: vm.readyAt,
      terminatedAt: vm.terminatedAt,
      on: vm.status !== 'OFF',
    }),
  );

  const cloudMachineIds = [...new Set(vms.map((vm) => vm.machineId))];
  const firstVm = vms.reduce<number>((min, vm) => Math.min(min, vm.createdAt.getTime()), Infinity);
  const frameRows =
    cloudMachineIds.length === 0
      ? []
      : await ctx.db.renderedFrame.findMany({
          where: { machineId: { in: cloudMachineIds }, finishedAt: { gte: new Date(Math.min(firstVm, month.start.getTime())), lt: month.end } },
          select: { machineId: true, jobId: true, seconds: true, finishedAt: true, job: { select: { number: true } } },
        });
  const frames: CloudFrameInput[] = frameRows.flatMap((row) => (row.machineId === null ? [] : [{ machineId: row.machineId, jobNumber: row.job.number, seconds: row.seconds, finishedAt: row.finishedAt }]));

  // A velocidade: a nuvem pela VM de cada frame; as torres pela placa delas.
  const samples: SpeedSample[] = [];
  const vmsByMachine = new Map<string, CloudVmInput[]>();
  for (const vm of vms) vmsByMachine.set(vm.machineId, [...(vmsByMachine.get(vm.machineId) ?? []), vm]);
  for (const row of frameRows) {
    if (row.machineId === null || row.seconds === null || row.finishedAt < speedFrom) continue;
    const at = row.finishedAt.getTime();
    const vm = vmsByMachine.get(row.machineId)?.find((item) => at >= item.createdAt.getTime() && at <= (item.terminatedAt ?? ctx.now).getTime());
    if (vm !== undefined) samples.push({ jobId: row.jobId, model: gpuModel(vm.label), frames: 1, seconds: row.seconds });
  }
  const towers = await ctx.db.machine.findMany({ where: { kind: { not: 'CLOUD' } }, select: { id: true, gpuNames: true, ownerId: true, gpuHourRate: true } });
  const towerModel = new Map(towers.flatMap((tower) => (tower.gpuNames[0] === undefined ? [] : [[tower.id, gpuModel(tower.gpuNames[0])] as const])));
  if (towerModel.size > 0) {
    const grouped = await ctx.db.renderedFrame.groupBy({
      by: ['jobId', 'machineId'],
      where: { machineId: { in: [...towerModel.keys()] }, finishedAt: { gte: speedFrom, lt: month.end }, seconds: { not: null } },
      _count: { _all: true },
      _sum: { seconds: true },
    });
    for (const row of grouped) {
      const model = row.machineId === null ? undefined : towerModel.get(row.machineId);
      if (model !== undefined) samples.push({ jobId: row.jobId, model, frames: row._count._all, seconds: row._sum.seconds ?? 0 });
    }
  }

  const rates = towers.filter((tower) => tower.ownerId !== null && tower.gpuHourRate !== null).map((tower) => Number(tower.gpuHourRate));
  const summary = summarizeCloud({
    range: month,
    now: ctx.now,
    vms: provider === 'all' ? vms : vms.filter((vm) => vm.provider === provider),
    frames,
    speeds: speedIndex(samples),
    towerRateBrl: rates.length === 0 ? DEFAULT_TOWER_RATE_BRL : rates.reduce((sum, rate) => sum + rate, 0) / rates.length,
    towerFromLessor: rates.length > 0,
  });
  return { ...summary, month, label: monthLabel(key), previous: shiftMonth(key, -1), next: key === current ? null : shiftMonth(key, 1), provider, brlPerUsd: BRL_PER_USD };
}

export function providerLabel(provider: string): string {
  return CLOUD_PROVIDER_LABEL[provider as CloudProviderName] ?? provider;
}

// ─────────────────────────────── O CSV ───────────────────────────────

function decimal(value: number, digits = 2): string {
  return value.toFixed(digits).replace('.', ',');
}

/** Uma linha por VM do mês, como o CSV das máquinas (`;`, vírgula, BOM). */
export function cloudCsv(report: CloudReport): string {
  const header = ['Month', 'Machine', 'Type', 'Provider', 'Turned on (UTC)', 'US$ per hour', 'Hours on', 'Setup (min)', 'Frames', 'Render GPU hours', 'Rendering %', 'Cost (US$)', ...(farmOf().rentals ? ['Cost (R$)'] : []), 'Jobs'];
  const lines = report.vms.map((row) =>
    [
      report.month.key,
      row.name,
      row.label,
      providerLabel(row.provider),
      row.startedAt.toISOString().slice(0, 16).replace('T', ' '),
      decimal(row.centsPerHour / 100),
      decimal(row.hours),
      row.setupMinutes === null ? '' : String(row.setupMinutes),
      String(row.frames),
      decimal(row.renderGpuHours),
      decimal(row.use * 100, 0),
      decimal(row.costUsd),
      ...(farmOf().rentals ? [decimal(row.costUsd * BRL_PER_USD)] : []),
      row.jobs.map((job) => `#${job}`).join(' '),
    ].join(';'),
  );
  return `﻿${[header.join(';'), ...lines].join('\r\n')}\r\n`;
}
