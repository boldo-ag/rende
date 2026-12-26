/**
 * A TABELA DAS TAREFAS DO JOB (marco 8; o desenho é a opção C do mockup do time, 15/10/2026) — puro.
 * Cada tarefa é uma linha, como na lista de jobs ("2", a miniatura, "Frames 10-19", o status, o
 * progresso, o tempo médio do frame, a máquina e quando), e, aberta, TODOS os frames dela vêm logo
 * abaixo, na mesma tabela, numerados como subtask (2.1, 2.2…): o número, o status, o tempo de render,
 * a máquina e a hora. Para o artista ver o frame que demora e otimizar a cena.
 *
 *   - o TEMPO de um frame vem do agente (`RenderedFrame`, o log do C4D); o frame de antes do marco 8 o
 *     acha nos `timings` da tentativa que o fez (0.8.0); sem nenhum dos dois, `—`;
 *   - o frame que está RODANDO conta desde o fim do frame anterior desta tentativa (ou desde o começo
 *     dela: o primeiro frame do bloco inclui abrir a cena), e leva o percentual que o C4D disse
 *     (`framePercent`, pelo sinal de vida) quando ele chegou depois que o frame começou;
 *   - os frames que ainda não começaram também têm linha, com o estado da task (Queued, Failed…);
 *   - os LENTOS: os que levaram 1,5× a mediana ou mais (com 4 frames medidos ou mais); e o mais lento;
 *   - a falha da task (`failure`): quantas, a frase, onde e quando.
 *
 * Desde 16/10/2026 a página do job mostra esta conta como a grade de tarefas e os cards dos frames
 * (`job-board.ts`, o desenho da 0.12.1); a tabela da opção C saiu.
 *
 * A análise da cena (o probe) vem primeiro, como uma linha sem frames.
 */

import type { TaskKind, TaskStatus } from '@/lib/db/types';
import { FARM_TIME_ZONE } from '@/lib/timezone';

import { TASK_STATUS_LABEL, taskTone, type Tone } from './labels';
import { frameRangeLabel } from './tasks';

/** Quanto um frame precisa passar da mediana para ser lento. */
export const SLOW_FACTOR = 1.5;

/** Com menos frames medidos que isso, ninguém é lento (a mediana não diz nada). */
export const SLOW_MIN_FRAMES = 4;

export interface AttemptInput {
  readonly machine: string | null;
  readonly lane: number;
  readonly startedAt: Date;
  readonly finishedAt: Date | null;
  readonly outcome: string;
  /** Os `timings` do `complete` (0.8.0): só os frames e o tempo de cada um interessam aqui. */
  readonly timings: unknown;
}

export interface TaskInput {
  readonly id: string;
  readonly kind: TaskKind;
  readonly index: number;
  readonly status: TaskStatus;
  readonly frameStart: number | null;
  readonly frameEnd: number | null;
  readonly frameStep: number | null;
  readonly failures: number;
  readonly lastError: string | null;
  /** O worker pediu para ela ceder a máquina a um job urgente (marco 5): "Yielding", em laranja. */
  readonly yieldRequestedAt: Date | null;
  /** Na ordem em que começaram. */
  readonly attempts: readonly AttemptInput[];
  /** O percentual do frame que roda e quando chegou (15/10/2026; ausente nos testes de antes). */
  readonly framePercent?: number | null;
  readonly framePercentAt?: Date | null;
  /** Os frames (no upscale, as imagens) já feitos — o sinal de vida conta (marco 10). */
  readonly framesDone?: number;
}

export interface RenderedInput {
  readonly frame: number;
  readonly seconds: number | null;
  readonly machine: string | null;
  readonly lane: number;
  readonly finishedAt: Date;
}

export interface ImageInput {
  readonly frame: number;
  readonly name: string;
  /** O link (PNG e JPEG, para quem vê as imagens do job), ou `null`. */
  readonly url: string | null;
  readonly createdAt: Date;
}

/** Um frame da task (uma linha da tabela, embaixo dela): feito, rodando, ou ainda na fila. */
export interface FrameRow {
  readonly frame: number;
  /** O número de subtask: `2.1`, `2.2`… (a task e a ordem do frame dentro dela). */
  readonly num: string;
  /** `queued`, `failed` e `canceled`: o frame que não começou, com o estado da task. */
  readonly state: 'done' | 'rendering' | 'queued' | 'failed' | 'canceled';
  /** `Done`, `Rendering`, `Queued`… */
  readonly stateLabel: string;
  /** `22 min 10 s` (no que roda: há quanto tempo), ou `—`. */
  readonly time: string;
  readonly seconds: number | null;
  /** Levou 1,5× a mediana ou mais. */
  readonly slow: boolean;
  /** O mais lento do job. */
  readonly slowest: boolean;
  /** O frame que roda: o percentual que o C4D disse (pelo sinal de vida), ou `null`. */
  readonly percent: number | null;
  /** O frame que roda: há quantos segundos (o `time` dele, em número). Só nele. */
  readonly elapsed?: number;
  /** `TOWER-02 · GPU 1`, ou `null`. */
  readonly machine: string | null;
  /** `Oct 15, 6:01 AM`, ou `null`. */
  readonly finished: string | null;
  /** O nome do arquivo (o visor abre por ele) e o link da imagem. */
  readonly image: { readonly name: string; readonly url: string | null } | null;
}

export type GroupState = 'analysis' | 'rendering' | 'yielding' | 'done' | 'queued' | 'failed' | 'canceled';

/** A falha da task, para o popup do selo "1 failure". */
export interface TaskFailure {
  /** `Failed 1 time · trying again`, `Failed 3 times`. */
  readonly title: string;
  /** A frase do erro. */
  readonly error: string;
  /** `TOWER-02 · GPU 0 · Oct 15, 5:12 AM`, ou `null`. */
  readonly where: string | null;
}

export interface TaskGroup {
  readonly id: string;
  readonly kind: TaskKind;
  /** O número da tarefa de render na ordem dos frames (`2`); `null` na análise. */
  readonly number: number | null;
  /** `Frames 10-19`, ou `Scene analysis`. */
  readonly label: string;
  /** `10 frames`, ou `null` na análise. */
  readonly sub: string | null;
  readonly state: GroupState;
  readonly statusLabel: string;
  readonly tone: Tone;
  /** De 0 a 1, e `7 / 10 frames` (vazio na análise). */
  readonly progress: number;
  readonly count: string;
  /** O tempo médio dos frames dela: `avg 22 min 10 s`, ou `null`. */
  readonly average: string | null;
  /** Quem faz (ou fez): `TOWER-01 · GPU 0`. */
  readonly machine: string | null;
  /** `started 3 h 41 min ago`, `took 3 h 42 min`, `back in line`… */
  readonly when: string | null;
  /** A última falha (o filtro "Failed" e o popup). */
  readonly error: string | null;
  /** Quantas falhas de verdade (o selo "1 failure"). */
  readonly failures: number;
  readonly failure: TaskFailure | null;
  /** Abre de saída: nunca (15/10/2026). Só o filtro "Slow frames" abre. */
  readonly open: boolean;
  /** Todos os frames da task, na ordem: os feitos, o que roda e os da fila. */
  readonly frames: readonly FrameRow[];
  readonly slowFrames: number;
  /** A imagem do último frame feito (a miniatura da linha), ou `null`. */
  readonly thumb: string | null;
  /** Na fila sem nada feito: a linha vai em cinza. */
  readonly muted: boolean;
}

export interface FramesStats {
  readonly measured: number;
  /** `22 min 10 s`. */
  readonly average: string;
  readonly slowest: { readonly frame: number; readonly time: string } | null;
}

export type FramesFilter = 'all' | 'rendering' | 'done' | 'queued' | 'failed' | 'slow';

export interface FramesView {
  /** Todas, na ordem: a análise e os renders pela ordem dos frames. */
  readonly groups: readonly TaskGroup[];
  /** Quantas em cada filtro (`slow`: quantos frames). */
  readonly counts: Readonly<Record<FramesFilter, number>>;
  readonly stats: FramesStats | null;
}

const FINISHED = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: FARM_TIME_ZONE });

/** `42 s`, `22 min 10 s`, `1 h 05 min`. */
export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `${total} s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes} min ${String(total % 60).padStart(2, '0')} s`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`;
}

/** `00:32:12`, `01:17:51`: o tempo no relógio, curto para caber no card do frame (16/10/2026). */
export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${pad(Math.floor(total / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
}

/** `01h 17min 45s`, `00h 32min 12s`: o tempo na peça da grade de tarefas (16/10/2026, o time). */
export function formatHms(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${pad(Math.floor(total / 3600))}h ${pad(Math.floor((total % 3600) / 60))}min ${pad(total % 60)}s`;
}

/** A máquina e a placa (a pista é a placa nas torres de 2 GPUs: uma por pista). */
export function machineLabel(machine: string | null, lane: number, lanes: boolean): string | null {
  if (machine === null) return null;
  return lanes ? `${machine} · GPU ${lane}` : machine;
}

/** Os frames de uma tarefa, na ordem do render. */
export function taskFrames(start: number, end: number, step: number): number[] {
  const frames: number[] = [];
  for (let frame = start; frame <= end; frame += Math.max(1, step)) frames.push(frame);
  return frames;
}

/** `1 frame`, `9 frames`. */
function framesWord(count: number): string {
  return `${count} frame${count === 1 ? '' : 's'}`;
}


/** O tempo de cada frame nos `timings` das tentativas que terminaram (0.8.0). */
function timingSeconds(attempts: readonly AttemptInput[]): Map<number, number> {
  const seconds = new Map<number, number>();
  for (const attempt of attempts) {
    const frames = (attempt.timings as { frames?: unknown } | null)?.frames;
    if (!Array.isArray(frames)) continue;
    for (const item of frames as Array<{ frame?: unknown; seconds?: unknown }>) {
      if (typeof item.frame === 'number' && typeof item.seconds === 'number') seconds.set(item.frame, item.seconds);
    }
  }
  return seconds;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[middle] as number) : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

/** A análise primeiro, depois o render, depois o upscale (marco 10): cada um na ordem dos frames. */
const KIND_ORDER: Readonly<Record<TaskKind, number>> = { PROBE: 0, RENDER: 1, UPSCALE: 2 };

function taskOrder(a: TaskInput, b: TaskInput): number {
  if (a.kind !== b.kind) return KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
  return (a.frameStart ?? 0) - (b.frameStart ?? 0) || a.index - b.index;
}

const secondsSince = (from: Date, now: Date): number => (now.getTime() - from.getTime()) / 1000;

/** Um tempo de frame que vale: mais que zero. */
const measured = (value: number | null | undefined): number | null => (value != null && value > 0 ? value : null);

type RawRow = Omit<FrameRow, 'slow' | 'slowest' | 'num'>;

const WAITING_LABEL: Readonly<Record<'queued' | 'failed' | 'canceled', string>> = { queued: 'Queued', failed: 'Failed', canceled: 'Canceled' };

interface Built {
  readonly group: Omit<TaskGroup, 'frames' | 'slowFrames'>;
  readonly frames: readonly RawRow[];
}

/** O popup da falha: quantas, a frase, e onde e quando foi a última. */
function failureOf(task: TaskInput, lanes: boolean): TaskFailure | null {
  if (task.failures === 0 || task.lastError === null) return null;
  const failed = [...task.attempts].reverse().find((attempt) => attempt.outcome === 'FAILED');
  const where = failed === undefined ? null : [machineLabel(failed.machine, failed.lane, lanes), failed.finishedAt === null ? null : FINISHED.format(failed.finishedAt)].filter((part) => part !== null).join(' · ');
  const times = `Failed ${task.failures} time${task.failures === 1 ? '' : 's'}`;
  return { title: task.status === 'FAILED' ? times : `${times} · trying again`, error: task.lastError, where: where === '' ? null : where };
}

function probeGroup(task: TaskInput, now: Date, lanes: boolean): Built {
  const last = task.attempts[task.attempts.length - 1];
  const when =
    task.status === 'RUNNING' && last !== undefined
      ? `reading for ${formatDuration(secondsSince(last.startedAt, now))}`
      : task.status === 'DONE' && last?.finishedAt != null
        ? `took ${formatDuration((last.finishedAt.getTime() - last.startedAt.getTime()) / 1000)}`
        : null;
  return {
    group: {
      id: task.id,
      kind: task.kind,
      number: null,
      label: 'Scene analysis',
      sub: null,
      state: 'analysis',
      statusLabel: TASK_STATUS_LABEL[task.status],
      tone: taskTone(task.status, task.failures),
      progress: task.status === 'DONE' ? 1 : 0,
      count: '',
      average: null,
      machine: last?.machine ?? null,
      when,
      error: task.failures > 0 ? task.lastError : null,
      failures: task.failures,
      failure: failureOf(task, lanes),
      open: false,
      thumb: null,
      muted: false,
    },
    frames: [],
  };
}

function groupState(task: TaskInput): GroupState {
  if (task.status === 'RUNNING') return task.yieldRequestedAt === null ? 'rendering' : 'yielding';
  if (task.status === 'DONE') return 'done';
  if (task.status === 'FAILED') return 'failed';
  if (task.status === 'CANCELED') return 'canceled';
  return 'queued';
}

function renderGroup(task: TaskInput, number: number, rendered: ReadonlyMap<number, RenderedInput>, images: ReadonlyMap<number, ImageInput>, now: Date, lanes: boolean): Built {
  const all = taskFrames(task.frameStart ?? 0, task.frameEnd ?? 0, task.frameStep ?? 1);
  const fromTimings = timingSeconds(task.attempts.filter((attempt) => attempt.outcome !== 'RUNNING'));
  const current = task.status === 'RUNNING' ? [...task.attempts].reverse().find((attempt) => attempt.outcome === 'RUNNING') : undefined;
  const last = current ?? task.attempts[task.attempts.length - 1];
  const isDone = (frame: number): boolean => rendered.has(frame) || images.has(frame);
  const done = all.filter(isDone);
  const notDone = all.filter((frame) => !isDone(frame));
  const rows: RawRow[] = done.map((frame) => {
    const row = rendered.get(frame);
    const image = images.get(frame);
    // 0 s não existe: era a linha repetida do C4D no Linux (agente 0.15.1 e antes). Vale o dos `timings`
    // do `complete`, onde o frame aparece duas vezes e a última, a certa, fica.
    const seconds = measured(row?.seconds) ?? measured(fromTimings.get(frame)) ?? null;
    const finishedAt = row?.finishedAt ?? image?.createdAt ?? null;
    return {
      frame,
      state: 'done',
      stateLabel: 'Done',
      time: seconds === null ? '—' : formatDuration(seconds),
      seconds,
      percent: null,
      machine: row === undefined ? machineLabel(last?.machine ?? null, last?.lane ?? 0, lanes) : machineLabel(row.machine, row.lane, lanes),
      finished: finishedAt === null ? null : FINISHED.format(finishedAt),
      image: image === undefined ? null : { name: image.name, url: image.url },
    };
  });
  // O frame rodando: o primeiro que não saiu, contado do fim do anterior nesta tentativa (ou do começo dela).
  let waiting = notDone;
  const running = current === undefined ? undefined : notDone[0];
  if (current !== undefined && running !== undefined) {
    const since = Math.max(current.startedAt.getTime(), ...done.map((frame) => (rendered.get(frame)?.finishedAt ?? images.get(frame)?.createdAt ?? new Date(0)).getTime()));
    // O percentual vale só se chegou depois que este frame começou (o de antes não enche a barra deste).
    const percent = task.framePercent != null && task.framePercentAt != null && task.framePercentAt.getTime() >= since ? task.framePercent : null;
    rows.push({
      frame: running,
      state: 'rendering',
      stateLabel: 'Rendering',
      time: formatDuration((now.getTime() - since) / 1000),
      elapsed: (now.getTime() - since) / 1000,
      seconds: null,
      percent,
      machine: machineLabel(current.machine, current.lane, lanes),
      finished: null,
      image: null,
    });
    waiting = notDone.slice(1);
  }
  const state = groupState(task);
  const started = rows.length;
  // Os que não começaram também viram linha (15/10/2026).
  // Na task feita sem o registro de cada frame (os jobs de antes da 0.7.0), eles estão feitos.
  for (const frame of waiting) {
    if (state === 'done') {
      const seconds = fromTimings.get(frame) ?? null;
      rows.push({ frame, state: 'done', stateLabel: 'Done', time: seconds === null ? '—' : formatDuration(seconds), seconds, percent: null, machine: machineLabel(last?.machine ?? null, last?.lane ?? 0, lanes), finished: null, image: null });
    } else {
      const waitState = state === 'failed' ? 'failed' : state === 'canceled' ? 'canceled' : 'queued';
      rows.push({ frame, state: waitState, stateLabel: WAITING_LABEL[waitState], time: '—', seconds: null, percent: null, machine: null, finished: null, image: null });
    }
  }
  rows.sort((a, b) => a.frame - b.frame);
  const known = rows.map((row) => row.seconds).filter((value): value is number => value !== null);
  const took = state === 'done' && last?.finishedAt != null ? (last.finishedAt.getTime() - (task.attempts[0]?.startedAt ?? last.startedAt).getTime()) / 1000 : null;
  const when =
    current !== undefined
      ? `started ${formatDuration(secondsSince(current.startedAt, now))} ago`
      : state === 'done'
        ? took === null
          ? null
          : `took ${formatDuration(took)}`
        : state === 'queued' && task.failures > 0
          ? 'back in line'
          : null;
  const lastImage = [...done].reverse().map((frame) => images.get(frame)?.url ?? null).find((url) => url !== null) ?? null;
  return {
    group: {
      id: task.id,
      kind: task.kind,
      number,
      label: `Frames ${frameRangeLabel(task.frameStart ?? 0, task.frameEnd ?? 0, task.frameStep ?? 1)}`,
      sub: framesWord(all.length),
      state,
      // Cedendo é atenção (laranja): a máquina termina o frame e vai para o job urgente.
      statusLabel: state === 'yielding' ? 'Yielding' : TASK_STATUS_LABEL[task.status],
      tone: state === 'yielding' ? 'caution' : taskTone(task.status, task.failures),
      // A task feita tem todos os frames, mesmo sem o registro de cada um (os jobs de antes da 0.7.0).
      progress: state === 'done' ? 1 : all.length === 0 ? 0 : done.length / all.length,
      count: `${state === 'done' ? all.length : done.length} / ${framesWord(all.length)}`,
      average: known.length === 0 ? null : `avg ${formatDuration(known.reduce((sum, value) => sum + value, 0) / known.length)}`,
      machine: last === undefined ? null : machineLabel(last.machine, last.lane, lanes),
      when,
      error: task.failures > 0 ? task.lastError : null,
      failures: task.failures,
      failure: failureOf(task, lanes),
      open: false,
      thumb: lastImage,
      muted: state === 'queued' && started === 0,
    },
    frames: rows,
  };
}

/**
 * Uma tarefa de upscale (marco 10): uma linha, sem os frames embaixo — o andamento é a conta das
 * imagens. No job de render, "Upscale 21-30" (os frames); no avulso, "Images 1-10" (a ordem das
 * imagens no zip, a partir de 1).
 */
function upscaleGroup(task: TaskInput, number: number, now: Date, lanes: boolean, standalone: boolean): Built {
  const all = taskFrames(task.frameStart ?? 0, task.frameEnd ?? 0, task.frameStep ?? 1);
  const current = task.status === 'RUNNING' ? [...task.attempts].reverse().find((attempt) => attempt.outcome === 'RUNNING') : undefined;
  const last = current ?? task.attempts[task.attempts.length - 1];
  const state = groupState(task);
  const done = state === 'done' ? all.length : Math.min(all.length, task.framesDone ?? 0);
  const took = state === 'done' && last?.finishedAt != null ? (last.finishedAt.getTime() - (task.attempts[0]?.startedAt ?? last.startedAt).getTime()) / 1000 : null;
  const range = standalone
    ? frameRangeLabel((task.frameStart ?? 0) + 1, (task.frameEnd ?? 0) + 1, task.frameStep ?? 1)
    : frameRangeLabel(task.frameStart ?? 0, task.frameEnd ?? 0, task.frameStep ?? 1);
  return {
    group: {
      id: task.id,
      kind: task.kind,
      number,
      label: standalone ? `Images ${range}` : `Upscale ${range}`,
      sub: standalone ? `${all.length} image${all.length === 1 ? '' : 's'}` : `upscale of ${framesWord(all.length)}`,
      state,
      statusLabel: TASK_STATUS_LABEL[task.status],
      tone: taskTone(task.status, task.failures),
      progress: all.length === 0 ? 0 : done / all.length,
      count: `${done} / ${all.length} image${all.length === 1 ? '' : 's'}`,
      average: took === null || all.length === 0 ? null : `avg ${formatDuration(took / all.length)}`,
      machine: last === undefined ? null : machineLabel(last.machine, last.lane, lanes),
      when: current !== undefined ? `started ${formatDuration(secondsSince(current.startedAt, now))} ago` : took === null ? (state === 'queued' && task.failures > 0 ? 'back in line' : null) : `took ${formatDuration(took)}`,
      error: task.failures > 0 ? task.lastError : null,
      failures: task.failures,
      failure: failureOf(task, lanes),
      open: false,
      thumb: null,
      muted: state === 'queued' && done === 0,
    },
    frames: [],
  };
}

/**
 * A lista inteira: as tarefas na ordem (a análise, e os renders pela ordem dos frames, numerados), cada
 * uma com os frames que começaram (numerados como subtask: 2.1, 2.2…), as contas do filtro e a do job
 * (a média e o mais lento). `lanes`: alguma máquina roda mais de uma pista (a placa aparece ao lado da
 * máquina).
 */
export function buildFramesView(input: {
  readonly tasks: readonly TaskInput[];
  readonly rendered: readonly RenderedInput[];
  readonly images: readonly ImageInput[];
  readonly now: Date;
  readonly lanes: boolean;
  /** Marco 10: o job avulso de upscale (as tarefas contam imagens do zip, e não frames). */
  readonly standalone?: boolean;
}): FramesView {
  const rendered = new Map(input.rendered.map((row) => [row.frame, row]));
  const images = new Map(input.images.map((image) => [image.frame, image]));
  let number = 0;
  const built = [...input.tasks].sort(taskOrder).map((task) => {
    if (task.kind === 'PROBE' || task.frameStart === null || task.frameEnd === null) return probeGroup(task, input.now, input.lanes);
    number += 1;
    if (task.kind === 'UPSCALE') return upscaleGroup(task, number, input.now, input.lanes, input.standalone === true);
    return renderGroup(task, number, rendered, images, input.now, input.lanes);
  });
  const measured = built.flatMap((item) => item.frames.filter((row) => row.seconds !== null).map((row) => ({ frame: row.frame, seconds: row.seconds as number })));
  const threshold = measured.length >= SLOW_MIN_FRAMES ? SLOW_FACTOR * median(measured.map((item) => item.seconds)) : Number.POSITIVE_INFINITY;
  const slowest = measured.reduce<{ frame: number; seconds: number } | null>((worst, item) => (worst === null || item.seconds > worst.seconds ? item : worst), null);
  const groups = built.map((item): TaskGroup => {
    const frames = item.frames.map((row, i) => ({
      ...row,
      num: `${item.group.number ?? 0}.${i + 1}`,
      slow: row.seconds !== null && row.seconds >= threshold,
      slowest: slowest !== null && measured.length > 1 && row.frame === slowest.frame && row.seconds !== null,
    }));
    return { ...item.group, frames, slowFrames: frames.filter((row) => row.slow).length };
  });
  const stats =
    measured.length === 0
      ? null
      : {
          measured: measured.length,
          average: formatDuration(measured.reduce((sum, item) => sum + item.seconds, 0) / measured.length),
          slowest: slowest === null || measured.length < 2 ? null : { frame: slowest.frame, time: formatDuration(slowest.seconds) },
        };
  const renders = groups.filter((group) => group.number !== null);
  const counts: Record<FramesFilter, number> = {
    all: renders.length,
    rendering: groups.filter((group) => group.state === 'rendering' || group.state === 'yielding').length,
    done: groups.filter((group) => group.state === 'done').length,
    queued: groups.filter((group) => group.state === 'queued').length,
    failed: groups.filter((group) => group.state === 'failed' || group.error !== null).length,
    slow: groups.reduce((sum, group) => sum + group.slowFrames, 0),
  };
  return { groups, counts, stats };
}
