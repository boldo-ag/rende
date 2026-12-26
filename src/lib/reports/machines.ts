/**
 * O RELATÓRIO DAS MÁQUINAS (marco 7, notas internas): quanto cada máquina renderizou num
 * mês e, nas máquinas alugadas, quanto a empresa paga ao locador.
 *
 * DE ONDE VEM: das tentativas de render que TERMINARAM (`TaskAttempt` com `finishedAt`), cortadas no
 * mês (horário de São Paulo, UTC−3 o ano todo desde 2019). Uma tentativa que atravessa a virada do
 * mês conta em cada mês a parte dela.
 *
 *   horas renderizando   o relógio da máquina com alguma pista renderizando (as pistas juntas: duas ao
 *                        mesmo tempo contam uma hora só);
 *   horas de placa       a duração de cada tentativa × as placas da pista dela (`gpus`; nas antigas, as
 *                        GPUs da máquina divididas pelas pistas de hoje), separadas em Acme e pessoal;
 *   pago                 horas de placa de job da COMPANY numa máquina COM locador e COM valor, nas
 *                        tentativas que terminaram, cederam ou foram canceladas pela empresa (`PAID`):
 *                        falha e máquina que caiu não contam. × o valor de hoje da máquina.
 *
 * O cálculo (`summarizeMonth`) é puro: o teste monta as tentativas na mão. A leitura do banco
 * (`machineReport`) só junta as linhas e diz quem vê o quê.
 */

import { z } from 'zod';

import { can, canSeeJob } from '@/lib/auth/permissions';
import { requireUser, type Ctx } from '@/lib/ctx';
import type { AttemptOutcome } from '@/lib/db/types';
import { companyLabel, farmOf } from '@/lib/farm';
import { laneGpus } from '@/lib/jobs/queue';
import { localDate, localMidnight } from '@/lib/timezone';

// ─────────────────────────────── O mês ───────────────────────────────

export interface MonthRange {
  /** `2026-10`. */
  readonly key: string;
  readonly start: Date;
  readonly end: Date;
}

/** O mês `2026-10` no fuso da farm: da meia-noite do dia 1 à do dia 1 seguinte. */
export function monthRange(key: string): MonthRange {
  const match = /^(\d{4})-(\d{2})$/u.exec(key);
  if (match === null) throw new Error(`"${key}" is not a month like 2026-10.`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) throw new Error(`"${key}" is not a month like 2026-10.`);
  return {
    key,
    start: localMidnight(year, month, 1),
    end: localMidnight(year, month + 1, 1),
  };
}

/** O mês de um instante, no fuso da farm. */
export function monthKeyOf(date: Date): string {
  const { year, month } = localDate(date);
  return `${year}-${String(month).padStart(2, '0')}`;
}

/** O mês antes ou depois (`step` = −1 ou +1). */
export function shiftMonth(key: string, step: number): string {
  const { year, month } = localDate(monthRange(key).start);
  const shifted = new Date(Date.UTC(year, month - 1 + step, 1));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}`;
}

const MONTH_LABEL = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** `October 2026`. */
export function monthLabel(key: string): string {
  const [year, month] = key.split('-').map(Number);
  return MONTH_LABEL.format(new Date(Date.UTC(year ?? 2026, (month ?? 1) - 1, 15)));
}

// ─────────────────────────────── O cálculo ───────────────────────────────

/** O que conta para o pagamento do locador. */
export const PAID_OUTCOMES: readonly AttemptOutcome[] = ['DONE', 'YIELDED', 'CANCELED'];

export interface ReportMachine {
  readonly id: string;
  readonly name: string;
  readonly ownerId: string | null;
  readonly ownerName: string | null;
  /** R$ por placa por hora, ou nulo. */
  readonly rate: number | null;
  /** Apagada no painel (com histórico): só aparece no mês em que renderizou. */
  readonly removed?: boolean;
}

export interface ReportJob {
  readonly id: string;
  readonly number: number;
  /** Nulo: quem olha não pode ver o nome (o job da empresa para o locador de fora). */
  readonly name: string | null;
  readonly ownerId: string;
  readonly ownerName: string;
  readonly billing: 'COMPANY' | 'PERSONAL';
}

export interface ReportAttempt {
  readonly machineId: string;
  readonly jobId: string;
  readonly outcome: AttemptOutcome;
  readonly startedAt: Date;
  readonly finishedAt: Date;
  readonly gpus: number;
  readonly framesDone: number;
}

export interface MachineSummary {
  readonly machine: ReportMachine;
  readonly renderHours: number;
  readonly gpuHours: number;
  readonly companyGpuHours: number;
  readonly personalGpuHours: number;
  readonly frames: number;
  readonly jobs: number;
  readonly paidGpuHours: number;
  readonly amount: number;
}

export interface LessorSummary {
  readonly ownerId: string;
  readonly ownerName: string;
  readonly machines: number;
  readonly paidGpuHours: number;
  readonly amount: number;
}

/** Uma linha por máquina × job: o detalhe do CSV e a auditoria. */
export interface JobOnMachine {
  readonly machine: ReportMachine;
  readonly job: ReportJob;
  readonly renderHours: number;
  readonly gpuHours: number;
  readonly frames: number;
  readonly paidGpuHours: number;
  readonly amount: number;
  /** Job da empresa mandado pelo próprio dono da máquina: a auditoria confere. */
  readonly sentByLessor: boolean;
}

export interface MonthSummary {
  readonly machines: readonly MachineSummary[];
  readonly lessors: readonly LessorSummary[];
  readonly jobs: readonly JobOnMachine[];
}

const HOUR_MS = 3_600_000;

/** As horas cobertas por intervalos (as pistas que se sobrepõem contam uma vez). */
export function unionHours(intervals: readonly (readonly [number, number])[]): number {
  const sorted = [...intervals].filter(([from, to]) => to > from).sort((a, b) => a[0] - b[0]);
  let total = 0;
  let open: [number, number] | null = null;
  for (const [from, to] of sorted) {
    if (open === null || from > open[1]) {
      if (open !== null) total += open[1] - open[0];
      open = [from, to];
    } else open[1] = Math.max(open[1], to);
  }
  if (open !== null) total += open[1] - open[0];
  return total / HOUR_MS;
}

function money(value: number): number {
  return Math.round(value * 100) / 100;
}

/** O mês inteiro, a partir das tentativas (já filtradas para o que quem olha pode ver). */
export function summarizeMonth(range: MonthRange, machines: readonly ReportMachine[], jobs: readonly ReportJob[], attempts: readonly ReportAttempt[]): MonthSummary {
  const machineById = new Map(machines.map((machine) => [machine.id, machine]));
  const jobById = new Map(jobs.map((job) => [job.id, job]));
  const from = range.start.getTime();
  const to = range.end.getTime();

  interface Acc {
    intervals: [number, number][];
    gpuHours: number;
    company: number;
    personal: number;
    frames: number;
    paid: number;
  }
  const empty = (): Acc => ({ intervals: [], gpuHours: 0, company: 0, personal: 0, frames: 0, paid: 0 });
  const perMachine = new Map<string, Acc & { jobs: Set<string> }>();
  const perPair = new Map<string, Acc>();

  for (const attempt of attempts) {
    const machine = machineById.get(attempt.machineId);
    const job = jobById.get(attempt.jobId);
    if (machine === undefined || job === undefined) continue;
    const start = Math.max(attempt.startedAt.getTime(), from);
    const end = Math.min(attempt.finishedAt.getTime(), to);
    if (end <= start) continue;
    const hours = (end - start) / HOUR_MS;
    const gpuHours = hours * attempt.gpus;
    const paid = machine.ownerId !== null && machine.rate !== null && job.billing === 'COMPANY' && PAID_OUTCOMES.includes(attempt.outcome) ? gpuHours : 0;
    // Os frames contam no mês em que a tentativa terminou.
    const frames = attempt.finishedAt.getTime() > from && attempt.finishedAt.getTime() <= to ? attempt.framesDone : 0;

    const m = perMachine.get(machine.id) ?? { ...empty(), jobs: new Set<string>() };
    const p = perPair.get(`${machine.id} ${job.id}`) ?? empty();
    for (const acc of [m, p]) {
      acc.intervals.push([start, end]);
      acc.gpuHours += gpuHours;
      if (job.billing === 'COMPANY') acc.company += gpuHours;
      else acc.personal += gpuHours;
      acc.frames += frames;
      acc.paid += paid;
    }
    m.jobs.add(job.id);
    perMachine.set(machine.id, m);
    perPair.set(`${machine.id} ${job.id}`, p);
  }

  const machineRows = machines
    .map((machine): MachineSummary => {
      const acc = perMachine.get(machine.id);
      const paid = acc?.paid ?? 0;
      return {
        machine,
        renderHours: acc === undefined ? 0 : unionHours(acc.intervals),
        gpuHours: acc?.gpuHours ?? 0,
        companyGpuHours: acc?.company ?? 0,
        personalGpuHours: acc?.personal ?? 0,
        frames: acc?.frames ?? 0,
        jobs: acc?.jobs.size ?? 0,
        paidGpuHours: paid,
        amount: money(paid * (machine.rate ?? 0)),
      };
    })
    .sort((a, b) => a.machine.name.localeCompare(b.machine.name));

  const lessorMap = new Map<string, { ownerName: string; machines: number; paid: number; amount: number }>();
  for (const row of machineRows) {
    if (row.machine.ownerId === null) continue;
    const entry = lessorMap.get(row.machine.ownerId) ?? { ownerName: row.machine.ownerName ?? '—', machines: 0, paid: 0, amount: 0 };
    entry.machines += 1;
    entry.paid += row.paidGpuHours;
    entry.amount = money(entry.amount + row.amount);
    lessorMap.set(row.machine.ownerId, entry);
  }
  const lessors = [...lessorMap.entries()]
    .map(([ownerId, entry]): LessorSummary => ({ ownerId, ownerName: entry.ownerName, machines: entry.machines, paidGpuHours: entry.paid, amount: entry.amount }))
    .sort((a, b) => a.ownerName.localeCompare(b.ownerName));

  const jobRows: JobOnMachine[] = [];
  for (const [key, acc] of perPair) {
    const [machineId, jobId] = key.split(' ');
    const machine = machineById.get(machineId ?? '');
    const job = jobById.get(jobId ?? '');
    if (machine === undefined || job === undefined) continue;
    jobRows.push({
      machine,
      job,
      renderHours: unionHours(acc.intervals),
      gpuHours: acc.gpuHours,
      frames: acc.frames,
      paidGpuHours: acc.paid,
      amount: money(acc.paid * (machine.rate ?? 0)),
      sentByLessor: machine.ownerId !== null && job.billing === 'COMPANY' && job.ownerId === machine.ownerId,
    });
  }
  jobRows.sort((a, b) => a.machine.name.localeCompare(b.machine.name) || b.job.number - a.job.number);
  return { machines: machineRows, lessors, jobs: jobRows };
}

// ─────────────────────────────── A leitura ───────────────────────────────

export const MachineReportInput = z.object({ month: z.string().regex(/^\d{4}-\d{2}$/u).optional() });

export interface MachineReport extends MonthSummary {
  readonly month: MonthRange;
  readonly label: string;
  readonly previous: string;
  /** Nulo: é o mês de agora (não há "próximo"). */
  readonly next: string | null;
  /** Quem olha vê todas as máquinas (o admin) ou só as dele. */
  readonly allMachines: boolean;
}

/**
 * O relatório do mês para quem olha: o admin, de todas as máquinas; quem aluga, das dele (com os
 * mesmos números que a empresa vê). Quem não é admin nem tem máquina: nenhuma linha.
 */
export async function machineReport(ctx: Ctx, input: unknown): Promise<MachineReport> {
  const viewer = requireUser(ctx);
  const parsed = MachineReportInput.safeParse(input);
  const current = monthKeyOf(ctx.now);
  const key = parsed.success && parsed.data.month !== undefined && parsed.data.month <= current ? parsed.data.month : current;
  const month = monthRange(key);
  const allMachines = can(viewer.role, 'machine:manage');

  const machineRows = await ctx.db.machine.findMany({
    where: allMachines ? {} : { ownerId: viewer.id },
    select: { id: true, name: true, ownerId: true, gpuHourRate: true, gpuCount: true, renderLanes: true, removedAt: true, owner: { select: { name: true, email: true } } },
    orderBy: { name: 'asc' },
  });
  const machines = machineRows.map(
    (machine): ReportMachine => ({
      id: machine.id,
      name: machine.name,
      ownerId: machine.ownerId,
      ownerName: machine.owner === null ? null : (machine.owner.name ?? machine.owner.email),
      rate: machine.gpuHourRate === null ? null : Number(machine.gpuHourRate),
      removed: machine.removedAt !== null,
    }),
  );
  const fallbackGpus = new Map(machineRows.map((machine) => [machine.id, laneGpus(machine)]));

  const attemptRows = await ctx.db.taskAttempt.findMany({
    where: {
      machineId: { in: machines.map((machine) => machine.id) },
      slot: 'RENDER',
      task: { kind: 'RENDER' },
      finishedAt: { gt: month.start },
      startedAt: { lt: month.end },
    },
    select: {
      machineId: true,
      outcome: true,
      startedAt: true,
      finishedAt: true,
      gpus: true,
      framesDone: true,
      task: { select: { job: { select: { id: true, number: true, name: true, ownerId: true, billing: true, owner: { select: { name: true, email: true } } } } } },
    },
  });
  const jobs = new Map<string, ReportJob>();
  const attempts: ReportAttempt[] = [];
  for (const row of attemptRows) {
    if (row.finishedAt === null) continue;
    const job = row.task.job;
    if (!jobs.has(job.id)) {
      jobs.set(job.id, {
        id: job.id,
        number: job.number,
        name: canSeeJob(viewer, job) ? job.name : null,
        ownerId: job.ownerId,
        ownerName: job.owner.name ?? job.owner.email,
        billing: job.billing,
      });
    }
    attempts.push({
      machineId: row.machineId,
      jobId: job.id,
      outcome: row.outcome,
      startedAt: row.startedAt,
      finishedAt: row.finishedAt,
      gpus: row.gpus ?? fallbackGpus.get(row.machineId) ?? 1,
      framesDone: row.framesDone,
    });
  }

  const summary = summarizeMonth(month, machines, [...jobs.values()], attempts);
  return {
    ...summary,
    // A máquina apagada só aparece no mês em que renderizou.
    machines: summary.machines.filter((row) => row.machine.removed !== true || row.renderHours > 0),
    month,
    label: monthLabel(key),
    previous: shiftMonth(key, -1),
    next: key === current ? null : shiftMonth(key, 1),
    allMachines,
  };
}

/** O menu mostra "Reports" para o admin e para quem aluga máquina para a empresa. */
export async function reportsVisible(ctx: Ctx): Promise<boolean> {
  const viewer = requireUser(ctx);
  if (can(viewer.role, 'machine:manage')) return true;
  return farmOf().rentals && (await ctx.db.machine.count({ where: { ownerId: viewer.id } })) > 0;
}

// ─────────────────────────────── O CSV ───────────────────────────────

/** Número com vírgula, como o Excel em português abre. */
function decimal(value: number, digits = 2): string {
  return value.toFixed(digits).replace('.', ',');
}

function cell(value: string): string {
  return /[;"\n\r]/u.test(value) ? `"${value.replace(/"/gu, '""')}"` : value;
}

/**
 * O CSV do mês: uma linha por máquina × job, com tudo. Separado por `;` e com vírgula nos números,
 * que é como o Excel em português abre com dois cliques (o Google Sheets também lê). Com BOM, para os
 * acentos.
 */
export function reportCsv(report: MachineReport): string {
  const company = companyLabel(farmOf());
  const header = ['Month', 'Machine', 'Lessor', 'Job', 'Job name', 'Job owner', 'For', 'Render hours', 'GPU hours', 'Frames', 'Paid GPU hours', 'R$ per GPU-hour', 'Amount (R$)', 'Sent by the lessor'];
  const lines = report.jobs.map((row) =>
    [
      report.month.key,
      row.machine.name,
      row.machine.ownerName ?? company,
      `#${row.job.number}`,
      row.job.name ?? `${company} job`,
      row.job.ownerName,
      row.job.billing === 'COMPANY' ? company : 'Personal',
      decimal(row.renderHours),
      decimal(row.gpuHours),
      String(row.frames),
      decimal(row.paidGpuHours),
      row.machine.rate === null ? '' : decimal(row.machine.rate, 4),
      decimal(row.amount),
      row.sentByLessor ? 'yes' : '',
    ]
      .map(cell)
      .join(';'),
  );
  return `﻿${[header.join(';'), ...lines].join('\r\n')}\r\n`;
}
