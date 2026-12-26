/**
 * OS CRITÉRIOS DOS ALERTAS (marco 12) — de uma
 * foto da farm (`Snapshot`, montada em `snapshot.ts`) para a lista do que avisar (`Finding`). Puro.
 *
 *   entrega em risco     a previsão passa do prazo do render no Planner: URGENT; folga < 1 dia: WARNING
 *   frame lento          média dos últimos 5 frames > 10 min (o time)
 *   fila cheia           > 5 jobs esperando e um job rodando com > 4 h pela frente (o time)
 *   job parado na fila   > 1 h sem máquina
 *   frame que falha      o mesmo frame falhou 2 vezes
 *   farm parada          job na fila e nenhuma tarefa rodando há 10 min
 *   máquina              a torre caiu, disco < 30 GB, placa a 85 °C, 3 renders falhos seguidos (os emails de hoje)
 *   nuvem cara           máquina da nuvem ligada há > 8 h, ou o dia passou de US$ 150
 *   entrega no Drive     a entrega desistiu
 *
 * O FILTRO DO PLANNER (com ele ligado): a lentidão (frame lento, fila cheia, job parado) de um job com prazo e
 * folga de 1 dia ou mais NÃO vira alerta: entra em `quiet`, o rodapé da lista. Com folga menor, quem avisa é a
 * "entrega em risco". Sem projeto no Planner, vira INFO (só a lista). Sem o Planner ligado, os critérios valem
 * crus, como WARNING.
 *
 * As frases são da tela (inglês). As sugestões são botões: nada acontece sem o clique de um admin.
 */

import { IDLE_MINUTES } from '@/lib/cloud/catalog';
import { FARM_TIME_ZONE } from '@/lib/timezone';

import { forecastQueue, queueOrder, totalWork, type ForecastJob, type JobForecast } from './forecast';

// ─────────────────────────────── Os números (fixos, por decisão de 21/10/2026) ───────────────────────────────

export const SLOW_FRAME_SEC = 10 * 60;
export const QUEUE_LONG = 5;
export const RUN_LONG_SEC = 4 * 60 * 60;
export const TIGHT_MS = 24 * 60 * 60 * 1000;
export const STUCK_MS = 60 * 60 * 1000;
export const STUCK_DEADLINE_MS = 2 * 24 * 60 * 60 * 1000;
export const FAILS_TO_ALERT = 2;
export const FARM_IDLE_MS = 10 * 60 * 1000;
export const CLOUD_LONG_HOURS = 8;
export const CLOUD_DAY_CENTS = 15_000;
/** Uma placa da nuvem vale 0,875 de uma placa da torre (os testes da CENA04). */
export const CLOUD_GPU_FACTOR = 0.875;
/** A máquina da nuvem leva ~5 min para ficar pronta; a conta usa 10, com folga. */
export const CLOUD_SETUP_MS = 10 * 60 * 1000;
export const CLOUD_GPUS = 8;
export const URGENT_PRIORITY = 76;

// ─────────────────────────────── A foto da farm ───────────────────────────────

export interface SnapProject {
  readonly code: string;
  readonly name: string;
  readonly jobCode: string | null;
  readonly deadline: Date | null;
  readonly deadlineLabel: string | null;
  readonly deliveryLabel: string | null;
  /** `2026-10-23` */
  readonly deliveryDay: string | null;
  readonly phaseLabel: string | null;
  readonly phaseEndDay: string | null;
}

export interface SnapJob extends ForecastJob {
  readonly name: string;
  readonly status: 'QUEUED' | 'RENDERING';
  readonly framesDone: number;
  readonly frameCount: number;
  /** Pistas (placas) nele agora. */
  readonly gpusNow: number;
  /** A média dos últimos 5 frames DELE (o frame lento), ou `null`. */
  readonly ownSecPerFrame: number | null;
  /** De onde veio o `secPerFrame`: o job, outro job do projeto (o número), ou nada. */
  readonly spfFrom: { readonly kind: 'job' } | { readonly kind: 'project'; readonly number: number } | null;
  readonly project: SnapProject | null;
}

export interface SnapFailingTask {
  readonly taskId: string;
  readonly jobId: string;
  readonly jobNumber: number;
  readonly jobName: string;
  readonly frame: number | null;
  readonly failures: number;
  readonly lastError: string | null;
  readonly machine: string | null;
}

export interface SnapMachine {
  readonly id: string;
  readonly name: string;
  /** Minutos sem sinal (a torre ligada no painel), ou `null`. */
  readonly downMinutes: number | null;
  readonly disk: string | null;
  readonly hot: string | null;
  readonly failures: string | null;
}

export interface SnapCloudVm {
  readonly id: string;
  readonly name: string;
  readonly label: string;
  readonly hoursOn: number;
  readonly centsPerHour: number;
}

export interface CloudOffer {
  readonly product: string;
  readonly label: string;
  readonly centsPerHour: number;
}

export interface Snapshot {
  readonly now: Date;
  /** As pistas das máquinas ligadas que pegam job. */
  readonly lanes: number;
  readonly jobs: readonly SnapJob[];
  readonly failing: readonly SnapFailingTask[];
  readonly machines: readonly SnapMachine[];
  readonly cloud: {
    readonly vms: readonly SnapCloudVm[];
    readonly spentTodayCents: number;
    /** A 8× RTX 6000 Ada, com o preço; `null`: sem nuvem configurada, ou sem estoque. */
    readonly offer: CloudOffer | null;
    /** Quantas máquinas ainda cabem no limite. */
    readonly room: number;
  };
  readonly deliveryFailed: readonly { readonly jobId: string; readonly number: number; readonly name: string; readonly error: string | null }[];
  /** A última vez que uma tarefa de render começou ou acabou. */
  readonly lastActivityAt: Date | null;
  readonly plannerOn: boolean;
}

// ─────────────────────────────── O que sai ───────────────────────────────

export type AlertLevelName = 'URGENT' | 'WARNING' | 'FARM' | 'INFO';

export type SuggestionAction =
  | { readonly kind: 'priority'; readonly jobNumber: number; readonly priority: number }
  | { readonly kind: 'cloud'; readonly product: string; readonly count: number }
  | { readonly kind: 'link'; readonly href: string };

export interface Outcome {
  readonly text: string;
  readonly tone: 'good' | 'bad' | 'neutral';
}

export interface Suggestion {
  readonly id: string;
  readonly title: string;
  readonly text: string;
  readonly outcomes: readonly Outcome[];
  /** `Recommended · no extra cost`, `Costs money`… */
  readonly badge: string | null;
  readonly recommended: boolean;
  /** O texto do botão. */
  readonly button: string;
  readonly action: SuggestionAction;
}

export interface PlannerFact {
  readonly project: string;
  readonly jobCode: string | null;
  readonly lines: readonly string[];
  readonly verdict: Outcome | null;
}

export interface AlertData {
  /** As linhas do "What Rende saw". */
  readonly facts: readonly string[];
  readonly planner: readonly PlannerFact[];
  readonly suggestions: readonly Suggestion[];
  /** O job principal (a coluna Job da lista), ou `null`. */
  readonly job: { readonly number: number; readonly name: string; readonly status: string } | null;
}

export interface Finding {
  readonly key: string;
  readonly kind: string;
  readonly level: AlertLevelName;
  readonly title: string;
  readonly detail: string;
  readonly jobId: string | null;
  readonly data: AlertData;
}

export interface QuietJob {
  readonly number: number;
  readonly name: string;
  readonly reason: string;
}

export interface Evaluation {
  readonly findings: readonly Finding[];
  readonly quiet: readonly QuietJob[];
}

// ─────────────────────────────── As palavras ───────────────────────────────

const HOUR_MS = 60 * 60 * 1000;
const spDay = (at: Date): string => new Date(at.getTime() - 3 * HOUR_MS).toISOString().slice(0, 10);
const CLOCK = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: FARM_TIME_ZONE });
const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: FARM_TIME_ZONE });

/** `20:40`, `tomorrow 00:40`, `Oct 23, 20:00`. */
export function whenLabel(at: Date, now: Date): string {
  const day = spDay(at);
  if (day === spDay(now)) return CLOCK.format(at);
  if (day === spDay(new Date(now.getTime() + 24 * HOUR_MS))) return `tomorrow ${CLOCK.format(at)}`;
  return `${DAY.format(at)}, ${CLOCK.format(at)}`;
}

/** `today`, `tomorrow`, `on Oct 23`. */
export function dayWord(at: Date, now: Date): string {
  const day = spDay(at);
  if (day === spDay(now)) return 'today';
  if (day === spDay(new Date(now.getTime() + 24 * HOUR_MS))) return 'tomorrow';
  return `on ${DAY.format(at)}`;
}

/** `40 min`, `5 h 35 min`, `2 days`. */
export function spanLabel(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 48 * 60) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m === 0 ? `${h} h` : `${h} h ${m} min`;
  }
  return `${Math.round(minutes / (24 * 60))} days`;
}

const minPerFrame = (sec: number): string => `${(sec / 60).toFixed(1)} min per frame`;
const usd = (cents: number): string => `US$ ${(Math.max(0, cents) / 100).toFixed(2)}`;
const jobRef = (job: Pick<SnapJob, 'number' | 'name'>): string => `#${job.number} ${job.name}`;
const gpuWord = (n: number): string => (n === 1 ? '1 GPU' : `${n} GPUs`);

function jobFact(job: SnapJob, fc: JobForecast | undefined, now: Date): string {
  const state = job.status === 'RENDERING' && job.gpusNow > 0 ? `rendering on ${gpuWord(job.gpusNow)}` : 'waiting for a machine';
  const pace = job.secPerFrame === null ? 'no frame time yet' : job.spfFrom?.kind === 'project' ? `about ${minPerFrame(job.secPerFrame)} (from #${job.spfFrom.number}, same project)` : minPerFrame(job.secPerFrame);
  const end = fc?.endAt == null ? '' : ` · ends ${fc.atLeast ? 'at least ' : 'about '}${whenLabel(fc.endAt, now)}`;
  return `${jobRef(job)} · ${state} · ${job.framesDone} of ${job.frameCount} frames · ${pace}${end}`;
}

function plannerFact(job: SnapJob, fc: JobForecast | undefined, now: Date): PlannerFact | null {
  const project = job.project;
  if (project === null) return null;
  const lines: string[] = [];
  if (project.phaseLabel !== null && project.phaseEndDay !== null) lines.push(`${project.phaseLabel} ends ${dayWord(new Date(`${project.phaseEndDay}T12:00:00-03:00`), now)}`);
  if (project.deliveryLabel !== null && project.deliveryDay !== null) lines.push(`Next delivery: ${project.deliveryLabel}, ${dayWord(new Date(`${project.deliveryDay}T12:00:00-03:00`), now)}`);
  let verdict: Outcome | null = null;
  if (project.deadline !== null) {
    lines.push(`Render needed by ${whenLabel(project.deadline, now)}`);
    if (fc?.endAt != null) {
      const slack = project.deadline.getTime() - fc.endAt.getTime();
      verdict = slack < 0 ? { text: `Late by about ${spanLabel(-slack)}`, tone: 'bad' } : { text: `${spanLabel(slack)} of slack`, tone: slack < TIGHT_MS ? 'neutral' : 'good' };
    }
  }
  return { project: project.name, jobCode: project.jobCode, lines, verdict };
}

// ─────────────────────────────── As sugestões ───────────────────────────────

function prioritySuggestion(job: SnapJob, order: readonly SnapJob[], forecasts: Map<string, JobForecast>, snap: Snapshot): Suggestion | null {
  const index = order.findIndex((item) => item.id === job.id);
  const ahead = order.slice(0, index);
  if (ahead.length === 0 || job.secPerFrame === null || snap.lanes <= 0) return null;
  const work = Math.max(0, job.framesLeft) * job.secPerFrame;
  const priority = Math.min(100, Math.max(URGENT_PRIORITY, ...ahead.map((item) => item.priority + 1)));
  const shift = (work / snap.lanes) * 1000;
  const newEnd = new Date(snap.now.getTime() + shift);
  const outcomes: Outcome[] = [];
  let ok = true;
  const mine = job.project?.deadline ?? null;
  const mineOk = mine === null || newEnd <= mine;
  ok &&= mineOk;
  outcomes.push({ text: `#${job.number} ends about ${whenLabel(newEnd, snap.now)}${mine === null ? '' : mineOk ? `, before ${whenLabel(mine, snap.now)}` : `, still after ${whenLabel(mine, snap.now)}`}`, tone: mineOk ? 'good' : 'bad' });
  for (const other of ahead.filter((item) => item.project?.deadline != null).slice(0, 3)) {
    const before = forecasts.get(other.id)?.endAt;
    const deadline = other.project?.deadline;
    if (before == null || deadline == null) continue;
    const after = new Date(before.getTime() + shift);
    const fine = after <= deadline;
    ok &&= fine;
    outcomes.push({ text: `#${other.number} ends about ${whenLabel(after, snap.now)}, ${fine ? 'before' : 'after'} ${whenLabel(deadline, snap.now)}`, tone: fine ? 'good' : 'bad' });
  }
  return {
    id: 'priority',
    title: `Raise #${job.number} to priority ${priority}`,
    text: `The ${gpuWord(snap.lanes)} move to #${job.number} at the end of the frame they are on. The jobs ahead go back to the queue with their frames kept.`,
    outcomes,
    badge: ok ? 'Recommended · no extra cost' : 'No extra cost',
    recommended: ok,
    button: `Set priority ${priority}`,
    action: { kind: 'priority', jobNumber: job.number, priority },
  };
}

/** Quantas máquinas de 8 placas para o trabalho `work` acabar até `by` (no mínimo 1, no máximo o que cabe). */
function cloudCount(work: number, lanes: number, now: Date, by: Date | null, room: number): number {
  if (by === null) return Math.min(1, room);
  const seconds = (by.getTime() - now.getTime() - CLOUD_SETUP_MS) / 1000;
  if (seconds <= 0) return room;
  const needed = Math.ceil((work / seconds - lanes) / (CLOUD_GPUS * CLOUD_GPU_FACTOR));
  return Math.max(1, Math.min(room, needed));
}

function cloudSuggestion(snap: Snapshot, workUntil: number, by: Date | null, target: SnapJob | null, recommended: boolean): Suggestion | null {
  const offer = snap.cloud.offer;
  if (offer === null || snap.cloud.room <= 0) return null;
  const count = cloudCount(workUntil, snap.lanes, snap.now, by, snap.cloud.room);
  const lanes = snap.lanes + count * CLOUD_GPUS * CLOUD_GPU_FACTOR;
  const end = new Date(snap.now.getTime() + CLOUD_SETUP_MS + (workUntil / lanes) * 1000);
  const queueEnd = new Date(snap.now.getTime() + CLOUD_SETUP_MS + (totalWork(snap.jobs) / lanes) * 1000);
  const hours = (queueEnd.getTime() - snap.now.getTime()) / HOUR_MS;
  const outcomes: Outcome[] = [];
  const fine = by === null || end <= by;
  if (target !== null) outcomes.push({ text: `#${target.number} ends about ${whenLabel(end, snap.now)}${by === null ? '' : fine ? `, before ${whenLabel(by, snap.now)}` : `, still after ${whenLabel(by, snap.now)}`}`, tone: fine ? 'good' : 'bad' });
  outcomes.push({ text: `The queue ends about ${whenLabel(queueEnd, snap.now)}`, tone: 'neutral' });
  outcomes.push({ text: `${usd(count * offer.centsPerHour)} per hour · about ${usd(count * offer.centsPerHour * hours)} in total`, tone: 'neutral' });
  return {
    id: 'cloud',
    title: `Turn on ${count === 1 ? '1 cloud machine' : `${count} cloud machines`}, ${offer.label}${count === 1 ? '' : ' each'}`,
    text: `${count * CLOUD_GPUS} more GPUs for the queue. Ready in about 5 minutes; they shut down ${IDLE_MINUTES} minutes after the queue is empty.`,
    outcomes,
    badge: recommended && fine ? 'Recommended · costs money' : 'Costs money',
    recommended: recommended && fine,
    button: count === 1 ? 'Turn on 1 machine…' : `Turn on ${count} machines…`,
    action: { kind: 'cloud', product: offer.product, count },
  };
}

const openJob = (number: number): Suggestion => ({ id: 'open', title: `Open job #${number}`, text: 'See the frames, the errors and the machines.', outcomes: [], badge: null, recommended: false, button: 'Open job', action: { kind: 'link', href: `/jobs/${number}` } });
const openMachines = (href = '/machines'): Suggestion => ({ id: 'machines', title: 'Open Machines', text: 'See which machines are on, and their logs.', outcomes: [], badge: null, recommended: false, button: 'Open Machines', action: { kind: 'link', href } });

// ─────────────────────────────── Os critérios ───────────────────────────────

const jobOf = (job: SnapJob): AlertData['job'] => ({ number: job.number, name: job.name, status: job.status === 'RENDERING' && job.gpusNow > 0 ? 'Rendering' : 'Queued' });

export function evaluate(snap: Snapshot): Evaluation {
  const findings: Finding[] = [];
  const quiet: QuietJob[] = [];
  const now = snap.now;
  const order = queueOrder(snap.jobs);
  const forecasts = forecastQueue(order, snap.lanes, now);
  const covered = new Set<string>();

  // A entrega em risco (e a prioridade invertida).
  for (const [index, job] of order.entries()) {
    const fc = forecasts.get(job.id);
    const deadline = job.project?.deadline ?? null;
    if (!snap.plannerOn || deadline === null || fc?.endAt == null) continue;
    const slack = deadline.getTime() - fc.endAt.getTime();
    if (slack >= TIGHT_MS) continue;
    covered.add(job.id);
    const late = slack < 0;
    const waiting = job.gpusNow === 0;
    const ahead = order.slice(0, index);
    const blockers = ahead.filter((other) => other.gpusNow > 0).slice(0, 2);
    const title = late ? (waiting ? `${job.project?.name ?? job.name} is waiting and delivers ${dayWord(deadline, now)}` : `${jobRef(job)} may miss its delivery`) : `${jobRef(job)} is tight on time`;
    const blockerText = waiting && blockers.length > 0 ? `${blockers.map((other) => `#${other.number} ${other.name}`).join(' and ')} ${blockers.length === 1 ? 'holds' : 'hold'} the ${gpuWord(snap.lanes)}. ` : '';
    const detail = `${blockerText}Ends ${fc.atLeast ? 'at least' : 'about'} ${whenLabel(fc.endAt, now)}; the render is needed by ${whenLabel(deadline, now)}.`;
    const suggestions: Suggestion[] = [];
    const priority = prioritySuggestion(job, order, forecasts, snap);
    if (priority !== null) suggestions.push(priority);
    const cloud = cloudSuggestion(snap, totalWork(order.slice(0, index + 1)), deadline, job, priority?.recommended !== true);
    if (cloud !== null) suggestions.push(cloud);
    suggestions.push(openJob(job.number));
    findings.push({
      key: `deadline:job:${job.id}`,
      kind: 'deadline',
      level: late ? 'URGENT' : 'WARNING',
      title,
      detail,
      jobId: job.id,
      data: {
        facts: [jobFact(job, fc, now), ...ahead.filter((other) => other.gpusNow > 0 || other.project !== null).slice(0, 3).map((other) => jobFact(other, forecasts.get(other.id), now))],
        planner: [job, ...ahead.slice(0, 3)].flatMap((item) => plannerFact(item, forecasts.get(item.id), now) ?? []),
        suggestions,
        job: jobOf(job),
      },
    });
  }

  /** O filtro do Planner para a lentidão: `quiet` (folga), `info` (sem projeto) ou `warn` (sem Planner). */
  const filter = (job: SnapJob): 'quiet' | 'info' | 'warn' => {
    if (!snap.plannerOn) return 'warn';
    if (job.project?.deadline == null) return 'info';
    return 'quiet';
  };
  const quietReason = (job: SnapJob): string => {
    const fc = forecasts.get(job.id);
    const deadline = job.project?.deadline;
    if (deadline == null) return 'no render date in Planner';
    const slack = fc?.endAt == null ? null : deadline.getTime() - fc.endAt.getTime();
    return `${job.project?.deadlineLabel ?? 'render'} ${dayWord(deadline, now)}${slack === null ? '' : ` · ${spanLabel(slack)} of slack`}`;
  };

  // O frame lento.
  for (const job of order) {
    if (job.ownSecPerFrame === null || job.ownSecPerFrame <= SLOW_FRAME_SEC || job.gpusNow === 0 || covered.has(job.id)) continue;
    const verdict = filter(job);
    if (verdict === 'quiet') {
      quiet.push({ number: job.number, name: job.name, reason: quietReason(job) });
      continue;
    }
    const fc = forecasts.get(job.id);
    const cloud = cloudSuggestion(snap, totalWork(order.slice(0, order.indexOf(job) + 1)), null, job, true);
    findings.push({
      key: `slow:job:${job.id}`,
      kind: 'slow',
      level: verdict === 'warn' ? 'WARNING' : 'INFO',
      title: `Slow frames on ${jobRef(job)}`,
      detail: `${minPerFrame(job.ownSecPerFrame)} (last 5 frames, ${gpuWord(job.gpusNow)}).${fc?.endAt == null ? '' : ` Ends about ${whenLabel(fc.endAt, now)}.`}${verdict === 'info' ? ' No Planner project, so Rende cannot tell if it is late.' : ''}`,
      jobId: job.id,
      data: { facts: [jobFact(job, fc, now)], planner: [], suggestions: [...(cloud === null ? [] : [cloud]), openJob(job.number)], job: jobOf(job) },
    });
  }

  // A fila cheia.
  const waiting = order.filter((job) => job.gpusNow === 0);
  const longRunner = order.find((job) => job.gpusNow > 0 && (forecasts.get(job.id)?.endAt?.getTime() ?? 0) - now.getTime() > RUN_LONG_SEC * 1000);
  if (waiting.length > QUEUE_LONG && longRunner !== undefined && !waiting.some((job) => covered.has(job.id))) {
    const undated = waiting.filter((job) => filter(job) !== 'quiet');
    if (undated.length === 0) {
      quiet.push({ number: longRunner.number, name: longRunner.name, reason: `${waiting.length} jobs waiting, all with time before their deliveries` });
    } else {
      const left = (forecasts.get(longRunner.id)?.endAt?.getTime() ?? now.getTime()) - now.getTime();
      const cloud = cloudSuggestion(snap, totalWork(order), new Date(now.getTime() + RUN_LONG_SEC * 1000), null, true);
      findings.push({
        key: 'queue',
        kind: 'queue',
        level: snap.plannerOn ? 'INFO' : 'WARNING',
        title: `The queue is long: ${waiting.length} jobs waiting`,
        detail: `${jobRef(longRunner)} still needs about ${spanLabel(left)} on ${gpuWord(longRunner.gpusNow)}.${snap.plannerOn ? ` ${undated.length === 1 ? '1 waiting job has' : `${undated.length} waiting jobs have`} no Planner project.` : ''}`,
        jobId: null,
        data: { facts: [jobFact(longRunner, forecasts.get(longRunner.id), now), ...waiting.slice(0, 5).map((job) => jobFact(job, forecasts.get(job.id), now))], planner: [], suggestions: cloud === null ? [] : [cloud], job: null },
      });
    }
  }

  // O job parado na fila.
  for (const job of waiting) {
    if (covered.has(job.id) || job.submittedAt === null || now.getTime() - job.submittedAt.getTime() < STUCK_MS) continue;
    let verdict = filter(job);
    const deadline = job.project?.deadline ?? null;
    if (verdict === 'quiet' && deadline !== null && deadline.getTime() - now.getTime() < STUCK_DEADLINE_MS) verdict = 'warn';
    if (verdict === 'quiet') {
      quiet.push({ number: job.number, name: job.name, reason: quietReason(job) });
      continue;
    }
    const fc = forecasts.get(job.id);
    const priority = prioritySuggestion(job, order, forecasts, snap);
    findings.push({
      key: `stuck:job:${job.id}`,
      kind: 'stuck',
      level: verdict === 'warn' ? 'WARNING' : 'INFO',
      title: `${jobRef(job)} has waited ${spanLabel(now.getTime() - job.submittedAt.getTime())} for a machine`,
      detail: `${fc?.endAt == null ? 'No estimate yet.' : `Starts about ${whenLabel(fc.startAt, now)} and ends about ${whenLabel(fc.endAt, now)}.`}${deadline === null ? '' : ` The render is needed by ${whenLabel(deadline, now)}.`}`,
      jobId: job.id,
      data: { facts: [jobFact(job, fc, now)], planner: [plannerFact(job, fc, now)].flatMap((item) => item ?? []), suggestions: [...(priority === null ? [] : [priority]), openJob(job.number)], job: jobOf(job) },
    });
  }

  // O frame que falha.
  for (const task of snap.failing) {
    if (task.failures < FAILS_TO_ALERT) continue;
    findings.push({
      key: `fails:task:${task.taskId}`,
      kind: 'fails',
      level: 'FARM',
      title: `${task.frame === null ? 'A task' : `Frame ${task.frame}`} of #${task.jobNumber} failed ${task.failures === 2 ? 'twice' : `${task.failures} times`}`,
      detail: `${task.machine === null ? '' : `${task.machine} · `}${task.lastError ?? 'No error message.'} The job may stop on this frame.`,
      jobId: task.jobId,
      data: { facts: [`#${task.jobNumber} ${task.jobName} · ${task.frame === null ? 'task' : `frame ${task.frame}`} · ${task.failures} failures`], planner: [], suggestions: [openJob(task.jobNumber)], job: { number: task.jobNumber, name: task.jobName, status: 'Rendering' } },
    });
  }

  // A farm parada.
  const oldestWaiting = waiting.reduce<Date | null>((oldest, job) => (job.submittedAt !== null && (oldest === null || job.submittedAt < oldest) ? job.submittedAt : oldest), null);
  const busy = order.some((job) => job.gpusNow > 0);
  const idleSince = snap.lastActivityAt === null ? oldestWaiting : oldestWaiting === null ? null : new Date(Math.max(snap.lastActivityAt.getTime(), oldestWaiting.getTime()));
  if (!busy && waiting.length > 0 && idleSince !== null && now.getTime() - idleSince.getTime() >= FARM_IDLE_MS) {
    findings.push({
      key: 'farm:stopped',
      kind: 'farm-stopped',
      level: 'FARM',
      title: 'The farm is not taking jobs',
      detail: `${waiting.length === 1 ? '1 job is' : `${waiting.length} jobs are`} waiting, and no machine has taken a frame for ${spanLabel(now.getTime() - idleSince.getTime())}. ${snap.lanes === 0 ? 'No machine that takes jobs is on.' : `${gpuWord(snap.lanes)} are on.`}`,
      jobId: null,
      data: { facts: waiting.slice(0, 5).map((job) => jobFact(job, forecasts.get(job.id), now)), planner: [], suggestions: [openMachines()], job: null },
    });
  }

  // As máquinas (os emails de hoje).
  for (const machine of snap.machines) {
    const page = `/machines/${encodeURIComponent(machine.name)}`;
    const add = (kind: string, title: string, detail: string): void => {
      findings.push({ key: `${kind}:machine:${machine.id}`, kind: `machine-${kind}`, level: 'FARM', title, detail, jobId: null, data: { facts: [detail], planner: [], suggestions: [openMachines(page)], job: null } });
    };
    if (machine.downMinutes !== null) add('down', `${machine.name} went offline`, `No signal for ${spanLabel(machine.downMinutes * 60_000)}. Its tasks go back to the queue.`);
    if (machine.disk !== null) add('disk', `${machine.name}: disk almost full`, machine.disk);
    if (machine.hot !== null) add('hot', `${machine.name}: GPU too hot`, machine.hot);
    if (machine.failures !== null) add('failures', `${machine.name}: renders failing`, machine.failures);
  }

  // A nuvem cara.
  for (const vm of snap.cloud.vms) {
    if (vm.hoursOn < CLOUD_LONG_HOURS) continue;
    findings.push({
      key: `cloud:long:${vm.id}`,
      kind: 'cloud-long',
      level: 'WARNING',
      title: `${vm.name} has been on for ${Math.floor(vm.hoursOn)} h`,
      detail: `${vm.label} at ${usd(vm.centsPerHour)} per hour: about ${usd(vm.centsPerHour * vm.hoursOn)} so far.`,
      jobId: null,
      data: { facts: [`${vm.name} · ${vm.label} · ${usd(vm.centsPerHour)} per hour`], planner: [], suggestions: [openMachines(`/machines/${encodeURIComponent(vm.name)}`)], job: null },
    });
  }
  if (snap.cloud.spentTodayCents > CLOUD_DAY_CENTS) {
    findings.push({
      key: `cloud:spend:${spDay(now)}`,
      kind: 'cloud-spend',
      level: 'WARNING',
      title: `Cloud spend today: ${usd(snap.cloud.spentTodayCents)}`,
      detail: `Over the ${usd(CLOUD_DAY_CENTS)} line for one day.`,
      jobId: null,
      data: { facts: snap.cloud.vms.map((vm) => `${vm.name} · ${vm.label} · on for ${spanLabel(vm.hoursOn * HOUR_MS)}`), planner: [], suggestions: [openMachines()], job: null },
    });
  }

  // A entrega no Drive que desistiu.
  for (const item of snap.deliveryFailed) {
    findings.push({
      key: `delivery:job:${item.jobId}`,
      kind: 'delivery',
      level: 'FARM',
      title: `#${item.number} could not be delivered to Drive`,
      detail: item.error ?? 'The delivery gave up after its attempts.',
      jobId: item.jobId,
      data: { facts: [`#${item.number} ${item.name}`], planner: [], suggestions: [{ ...openJob(item.number), text: 'Use "Deliver again" on the job page.' }], job: { number: item.number, name: item.name, status: 'Done' } },
    });
  }

  return { findings, quiet };
}
