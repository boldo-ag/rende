/**
 * O NASCER DAS TAREFAS — puro.
 *
 * Todo job nasce com UMA tarefa de probe (índice 0): ler a cena com o `c4dpy` é uma tarefa da
 * fila como qualquer outra, e é sempre a primeira (é curta e destrava a tela).
 *
 * As tarefas de render nascem quando os frames estão na mão e o job foi mandado: no `submit`
 * (frames digitados, ou o probe já leu a cena), ou no fim do probe (o job foi mandado antes e os
 * frames vêm da cena), na mesma transação que grava o resultado. Cada uma é um pedaço de
 * `chunkFrames` (`src/lib/frames.ts`), com índice 1, 2, 3… na ordem dos frames.
 */

import { ValidationError } from '@/lib/errors';
import { chunkFrames, type FrameTask } from '@/lib/frames';

/** O índice do probe dentro do job. As de render começam em 1. */
export const PROBE_INDEX = 0;

/**
 * Frames por tarefa: 1 (16/10/2026, o time). Antes eram 10, para abrir a cena uma vez a cada 10
 * frames (~25 s a 1 min por frame). No job #25, com frames de ~2 h, o bloco de 10 virava ~20 h numa
 * placa só, e no fim do job 8 placas ficavam paradas esperando os últimos blocos. Com 1, toda placa
 * livre pega o frame seguinte até o fim. O campo saiu da tela; a API ainda aceita outro número.
 */
export const DEFAULT_CHUNK_SIZE = 1;

/** O maior bloco aceito. Mais que isso é uma tarefa que nunca termina antes do aluguel vencer. */
export const MAX_CHUNK_SIZE = 1000;

/** Uma tarefa de render, pronta para virar linha. */
export interface RenderTaskPlan {
  readonly index: number;
  readonly frameStart: number;
  readonly frameEnd: number;
  readonly frameStep: number;
  readonly frameCount: number;
}

/** Quantos frames tem `start..end` de `step` em `step`. */
export function frameCountOf(task: FrameTask): number {
  return Math.floor((task.end - task.start) / task.step) + 1;
}

/** Os frames → as tarefas de render do job, na ordem dos frames. */
export function planRenderTasks(frames: readonly number[], chunkSize: number): RenderTaskPlan[] {
  if (!Number.isSafeInteger(chunkSize) || chunkSize < 1 || chunkSize > MAX_CHUNK_SIZE) {
    const message = `Frames per task goes from 1 to ${MAX_CHUNK_SIZE}.`;
    throw new ValidationError(message, [{ path: 'chunkSize', message, code: 'out_of_range' }]);
  }
  return chunkFrames(frames, chunkSize).map((task, i) => ({
    index: PROBE_INDEX + 1 + i,
    frameStart: task.start,
    frameEnd: task.end,
    frameStep: task.step,
    frameCount: frameCountOf(task),
  }));
}

/** Os frames de uma tarefa, para a tela: `21-30`, `7`, `1-99x2`. */
export function frameRangeLabel(start: number, end: number, step: number): string {
  if (start === end) return String(start);
  return step === 1 ? `${start}-${end}` : `${start}-${end}x${step}`;
}
