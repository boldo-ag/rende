/**
 * AS DUAS ETAPAS DO ENVIO (14/10/2026, como outra farm) — puras. Subir a cena começa a ANÁLISE (o probe)
 * sozinha; o rascunho diz "Analyzing", depois "Ready to render" (ou "Analysis failed", ou "Scene
 * blocked" com textura faltando em material padrão), e só então dá para renderizar, com a quantidade
 * de frames no botão ("Render 331 frames"). Nasceu do job #11: a cena estava em "Current Frame" e
 * saiu um frame só, mandada antes de alguém ver a análise.
 */

import type { JobStatus } from '@/lib/db/types';

import { currentFrameWarning, frameCountLabel } from './draft-rules';
import { JOB_STATUS_LABEL, JOB_STATUS_TONE, type Tone } from './labels';
import { blockingMessage, currentFrameOnly } from './probe';

export interface AnalysisJob {
  readonly status: JobStatus;
  readonly probeAt: Date | null;
  /** A análise falhou de vez (a tarefa de probe FAILED). */
  readonly probeFailed: boolean;
  /** O JSON do probe (`null` antes da análise; a lista só o lê dos rascunhos). */
  readonly probe: unknown;
  readonly take: string | null;
  readonly framesFromScene: boolean;
  readonly frameList: string | null;
  readonly frameCount: number;
  /** Marco 10: alguma tarefa de upscale roda agora (o job diz "Upscaling" em vez de "Rendering"). */
  readonly upscaling?: boolean;
}

/** O status que a lista e a página mostram: o rascunho pela análise; os outros, como sempre. */
export function jobStatusView(job: AnalysisJob): { readonly label: string; readonly tone: Tone } {
  if (job.status === 'RENDERING' && job.upscaling === true) return { label: 'Upscaling', tone: 'brand' };
  if (job.status !== 'DRAFT') return { label: JOB_STATUS_LABEL[job.status], tone: JOB_STATUS_TONE[job.status] };
  if (job.probeFailed) return { label: 'Analysis failed', tone: 'destructive' };
  if (job.probeAt === null) return { label: 'Analyzing', tone: 'neutral' };
  if (blockingMessage(job.probe) !== null) return { label: 'Scene blocked', tone: 'destructive' };
  return { label: 'Ready to render', tone: 'brand' };
}

/** O botão de renderizar o rascunho já analisado (`Render 331 frames`), ou `null`: não analisado, bloqueado ou sem frames. */
export function renderLabelOf(job: AnalysisJob): string | null {
  if (job.status !== 'DRAFT' || job.probeAt === null || job.frameList === null || job.frameCount === 0) return null;
  if (blockingMessage(job.probe) !== null) return null;
  return `Render ${frameCountLabel(job.frameCount)}`;
}

/** O aviso do rascunho que sai com um frame só porque a cena está em "Current Frame", ou `null`. */
export function renderWarningOf(job: AnalysisJob): string | null {
  if (job.status !== 'DRAFT' || !job.framesFromScene) return null;
  const frame = currentFrameOnly(job.probe, job.take);
  return frame === null ? null : currentFrameWarning(frame);
}
