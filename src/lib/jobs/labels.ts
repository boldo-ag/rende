/**
 * As PALAVRAS e as CORES dos estados — um lugar só (o `ITEM_STATUS_TONE` do Planner morava assim).
 *
 * A cor é dado, não tema: quem escolhe o tom da pílula é o estado. Os tons são os papéis da paleta
 * de outro app nosso (`src/components/ui/chip.tsx`): `brand` roxo, o que está andando; `positive` azul, o
 * que deu certo; `caution` laranja, atenção (uma tarefa que tentou de novo, uma máquina sumida);
 * `destructive` vermelho, o que falhou; `neutral`, o que espera.
 *
 * Puro, e em inglês: é o texto da tela.
 */

import type { JobStatus, TaskStatus } from '@/lib/db/types';
import { FARM_TIME_ZONE } from '@/lib/timezone';

/** O mesmo vocabulário do `ChipTone` da UI, sem importar a UI. */
export type Tone = 'neutral' | 'brand' | 'positive' | 'caution' | 'destructive';

export const JOB_STATUS_LABEL: Readonly<Record<JobStatus, string>> = {
  DRAFT: 'Draft',
  QUEUED: 'Queued',
  RENDERING: 'Rendering',
  PAUSED: 'Paused',
  DONE: 'Done',
  FAILED: 'Failed',
  CANCELED: 'Canceled',
};

export const JOB_STATUS_TONE: Readonly<Record<JobStatus, Tone>> = {
  DRAFT: 'neutral',
  QUEUED: 'neutral',
  RENDERING: 'brand',
  PAUSED: 'neutral',
  DONE: 'positive',
  FAILED: 'destructive',
  CANCELED: 'neutral',
};

export const TASK_STATUS_LABEL: Readonly<Record<TaskStatus, string>> = {
  QUEUED: 'Queued',
  RUNNING: 'Rendering',
  DONE: 'Done',
  FAILED: 'Failed',
  CANCELED: 'Canceled',
};

/** O tom de uma tarefa: na fila depois de uma falha é atenção, e não espera. */
export function taskTone(status: TaskStatus, failures: number): Tone {
  switch (status) {
    case 'RUNNING':
      return 'brand';
    case 'DONE':
      return 'positive';
    case 'FAILED':
      return 'destructive';
    case 'QUEUED':
      return failures > 0 ? 'caution' : 'neutral';
    case 'CANCELED':
      return 'neutral';
  }
}

const NUMBER = new Intl.NumberFormat('en-US');

/** `1 frame`, `120 frames`. */
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${NUMBER.format(count)} ${count === 1 ? one : many}`;
}

/**
 * Quantas máquinas e placas renderizam um job agora (a lista de jobs, 16/10/2026: só um
 * número; quais são está na página do job). `short` cabe na coluna da tabela (`3 · 10 GPUs`), `long`
 * no cartão e no `title` (`3 machines · 10 GPUs`). `null`: nenhuma.
 */
export function workingLabel(machines: number, gpus: number): { readonly short: string; readonly long: string } | null {
  if (machines === 0) return null;
  return { short: `${NUMBER.format(machines)} · ${plural(gpus, 'GPU')}`, long: `${plural(machines, 'machine')} · ${plural(gpus, 'GPU')}` };
}

/** O progresso da lista: `120 / 241 frames`, ou a espera pela cena. */
export function framesProgressLabel(framesDone: number, frameCount: number, framesKnown: boolean, unit: 'frame' | 'image' = 'frame'): string {
  if (!framesKnown) return 'Frames after the analysis';
  return `${NUMBER.format(framesDone)} / ${plural(frameCount, unit)}`;
}

/** A fração para a barra (0 a 1). */
export function progressFraction(framesDone: number, frameCount: number): number {
  if (frameCount <= 0) return 0;
  return Math.min(1, Math.max(0, framesDone / frameCount));
}

const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: FARM_TIME_ZONE });

/**
 * Quanto tempo faz, curto para caber na tabela: `just now`, `40 s ago`, `5 min ago`, `3 h ago`,
 * e a data (`Oct 12`, no fuso de São Paulo) depois de um dia. `—` quando não houve.
 */
export function ago(date: Date | null, now: Date): string {
  if (date === null) return '—';
  const seconds = Math.max(0, Math.round((now.getTime() - date.getTime()) / 1000));
  if (seconds < 10) return 'just now';
  if (seconds < 60) return `${seconds} s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return DAY.format(date);
}
