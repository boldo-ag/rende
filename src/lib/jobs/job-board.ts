/**
 * A PÁGINA DO JOB NO DESENHO DA 0.12.1 (16/10/2026, a opção D do mockup, a mais
 * limpa) — puro. Duas peças, tiradas da conta de `buildFramesView` (`frames-view.ts`):
 *
 *   - os CARDS DOS FRAMES (entre o Drive e as tarefas): os frames que já saíram — os que chegaram por
 *     último, até `FRAME_CARDS`, na ordem dos frames —, cada um com a imagem (que abre o visor) e o
 *     tempo que levou (`00:14:05`); o mais lento do job com o tempo em laranja;
 *   - a GRADE DAS TAREFAS: uma peça por tarefa (com 1 frame por tarefa, uma por frame), na cor do
 *     estado, com o percentual do frame que roda no canto (ou o status), embaixo a máquina com a placa
 *     e, numa 2ª linha, o tempo (`01h 17min 45s`), e a barra. A falha aparece ao parar o mouse na peça.
 */

import { formatClock, formatHms, type FrameRow, type FramesView, type ImageInput, type TaskGroup } from './frames-view';
import type { Tone } from './labels';

/** Quantos cards de frame a página mostra (os últimos que chegaram), como a faixa da 0.12.1. */
export const FRAME_CARDS = 48;

/** Uma peça da grade de tarefas. */
export interface TaskTile {
  readonly id: string;
  /** `Frame 71`; `Frames 71-80` nos jobs de antes de 16/10/2026; `Scene`; `Upscale 71`; `Images 1-10`. */
  readonly label: string;
  /** O canto: `62%` no frame que roda, `4 / 10` num bloco, `Reading`, `Yielding`, ou o status. */
  readonly corner: string;
  /** A 1ª linha de baixo: a máquina e a placa, a espera, ou as falhas. */
  readonly detail: string;
  /**
   * A 2ª linha (16/10/2026: a máquina e o tempo não cabem numa só): quanto o frame levou, ou há quanto
   * tempo o que roda está nele (`01h 17min 45s`). `null`: a linha fica vazia.
   */
  readonly time: string | null;
  readonly tone: Tone;
  /** De 0 a 1. */
  readonly progress: number;
  /** A falha, para o `title` da peça, ou `null`. */
  readonly tip: string | null;
  /** Na fila sem nada feito: o nome em cinza. */
  readonly muted: boolean;
}

/** Um card da faixa de frames. */
export interface FrameCard {
  readonly frame: number;
  /** O nome do arquivo: o visor abre por ele. */
  readonly name: string;
  /** O link da imagem (PNG e JPEG, para quem vê as imagens), ou `null`: o EXR aparece pelo nome. */
  readonly url: string | null;
  /** `00:14:05` (o relógio cabe no card), ou `—` quando o tempo não chegou. */
  readonly time: string;
  /** O mais lento do job: o tempo em laranja. */
  readonly slowest: boolean;
}

/** O frame de uma tarefa de 1 frame só (o padrão desde 16/10/2026), ou `null`. */
function onlyFrame(group: TaskGroup): FrameRow | null {
  return group.kind === 'RENDER' && group.frames.length === 1 ? (group.frames[0] ?? null) : null;
}

function tileLabel(group: TaskGroup, single: FrameRow | null): string {
  if (group.number === null) return 'Scene';
  return single === null ? group.label : `Frame ${single.frame}`;
}

function tileCorner(group: TaskGroup, single: FrameRow | null): string {
  if (group.number === null) return group.statusLabel === 'Rendering' ? 'Reading' : group.statusLabel;
  if (group.state === 'yielding') return 'Yielding';
  if (group.state !== 'rendering') return group.statusLabel;
  if (single !== null) return single.percent === null ? 'Rendering' : `${single.percent}%`;
  // Um bloco (os jobs de antes de 16/10/2026) e o upscale: quantos já saíram (`4 / 10`).
  return group.count.replace(/ (frames?|images?)$/u, '');
}

function tileDetail(group: TaskGroup): string {
  const failures = `${group.failures} failure${group.failures === 1 ? '' : 's'}`;
  // Curto: a peça tem ~140 px de texto. A frase da falha mora no `title`.
  if (group.state === 'queued') return group.failures === 0 ? 'Waiting' : `Retrying, ${failures}`;
  if (group.state === 'failed') return failures;
  return group.machine ?? '—';
}

/** A 2ª linha: o tempo do frame feito, ou há quanto tempo o que roda está nele. Só nas tarefas de 1 frame. */
function tileTime(single: FrameRow | null): string | null {
  if (single === null) return null;
  if (single.state === 'done') return single.seconds === null ? null : formatHms(single.seconds);
  if (single.state === 'rendering') return single.elapsed === undefined ? null : formatHms(single.elapsed);
  return null;
}

/** A barra: no frame que roda, o percentual do C4D; no resto, a conta da tarefa. */
function tileProgress(group: TaskGroup, single: FrameRow | null): number {
  if (single?.state === 'rendering' && single.percent !== null) return single.percent / 100;
  return group.progress;
}

function tileTip(group: TaskGroup): string | null {
  const { failure } = group;
  if (failure === null) return null;
  return `${failure.title}: ${failure.error}${failure.where === null ? '' : ` (${failure.where})`}`;
}

/** As peças da grade, na ordem da conta: a análise da cena, os renders pela ordem dos frames e o upscale. */
export function taskTiles(view: FramesView): TaskTile[] {
  return view.groups.map((group) => {
    const single = onlyFrame(group);
    return {
      id: group.id,
      label: tileLabel(group, single),
      corner: tileCorner(group, single),
      detail: tileDetail(group),
      time: tileTime(single),
      tone: group.tone,
      progress: tileProgress(group, single),
      tip: tileTip(group),
      muted: group.muted,
    };
  });
}

/**
 * Os cards dos frames: as imagens que chegaram por último (até `limit`), na ordem dos frames, com o
 * tempo de cada uma pela conta das tarefas. Um frame sem conta (o job avulso de upscale, ou um frame de
 * antes do marco 8) leva `—`.
 */
export function frameCards(view: FramesView, images: readonly ImageInput[], limit = FRAME_CARDS): FrameCard[] {
  const rows = new Map<number, FrameRow>();
  for (const group of view.groups) for (const row of group.frames) if (row.state === 'done') rows.set(row.frame, row);
  const latest = [...images].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.frame - a.frame).slice(0, Math.max(0, limit));
  return latest
    .sort((a, b) => a.frame - b.frame)
    .map((image) => {
      const row = rows.get(image.frame);
      return { frame: image.frame, name: image.name, url: image.url, time: row?.seconds == null ? '—' : formatClock(row.seconds), slowest: row?.slowest === true };
    });
}
