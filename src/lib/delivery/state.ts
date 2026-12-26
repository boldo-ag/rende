/**
 * AS REGRAS DA ENTREGA, puras: o ciclo de uma entrega, o que fazer depois de cada falha e o que a
 * tela mostra.
 *
 *   (job DONE, ou "Deliver again")
 *        │
 *        ▼
 *     PENDING ──worker pega──▶ DELIVERING ──zip no Drive, conferido──▶ DELIVERED
 *        ▲                        │
 *        ├── falhou, tenta de novo┤  (espera crescente: 1, 2, 4, 8, 16, 30 min…; a 8ª falha: FAILED,
 *        │                        │   ~1,5 h depois da primeira)
 *        ├── conta/cota/parando ──┘  (não gasta tentativa: espera a conta ser consertada, a cota
 *        │                            do dia, ou o worker voltar)
 *        └── pedido no meio ──────── (terminou com um pedido mais novo que o começo: entrega de novo)
 *
 * O worker que morre no meio deixa a entrega DELIVERING com o aluguel vencendo em 2 min; quem pegar
 * depois retoma do último pedaço que o Drive confirmou.
 */

import type { DeliveryStatus, JobStatus } from '@/lib/db/types';
import type { Tone } from '@/lib/jobs/labels';

import { DriveError } from './drive';
import { ZipPlanError, ZipSourceError } from './zip';

/** Falhas de verdade antes de desistir (a "Deliver again" recomeça a conta). */
export const DELIVERY_MAX_ATTEMPTS = 8;
/** O aluguel da entrega: o worker renova a cada 30 s; sem renovar, outro worker pode retomar. */
export const DELIVERY_LEASE_MS = 2 * 60_000;
export const DELIVERY_LEASE_RENEW_MS = 30_000;
/** A conta do Drive com problema (token revogado, pasta sem acesso): tenta de novo a cada 10 min. */
export const ACCOUNT_WAIT_MS = 10 * 60_000;
/** A cota do dia (750 GB) ou o espaço do Drive: tenta de novo a cada hora. */
export const QUOTA_WAIT_MS = 60 * 60_000;
/** O Drive aceita 750 GB por dia por conta, e nenhum arquivo maior que isso (conta conservadora: 10⁹). */
export const DRIVE_DAILY_LIMIT_BYTES = 750 * 1_000_000_000;

/** Os status de job de onde se entrega: o automático só do DONE; o FAILED e o CANCELED, só pedindo. */
export const DELIVERABLE_JOB_STATUS: readonly JobStatus[] = ['DONE', 'FAILED', 'CANCELED'];

/** Uma falha que não adianta repetir (não há o que entregar, o arquivo sumiu do R2, grande demais). */
export class DeliveryError extends Error {
  override readonly name = 'DeliveryError';
  readonly permanent: boolean;

  constructor(message: string, options: { readonly permanent: boolean }) {
    super(message);
    this.permanent = options.permanent;
  }
}

/** Espera antes da próxima tentativa: 1 min, 2, 4, 8, 16… até 30 min. */
export function deliveryBackoffMs(attempt: number): number {
  const safe = Math.max(1, Math.floor(attempt));
  return Math.min(60_000 * 2 ** (safe - 1), 30 * 60_000);
}

/** O que a falha pede. */
export type FailureClass = 'retry' | 'account' | 'quota' | 'permanent' | 'stopped';

export function classifyFailure(error: unknown): FailureClass {
  if (error instanceof DeliveryError) return error.permanent ? 'permanent' : 'retry';
  if (error instanceof ZipPlanError) return 'permanent';
  if (error instanceof ZipSourceError) return 'retry';
  if (error instanceof DriveError) {
    switch (error.kind) {
      case 'auth':
      case 'config':
        return 'account';
      case 'quota':
        return 'quota';
      case 'stopped':
        return 'stopped';
      default:
        return 'retry';
    }
  }
  return 'retry';
}

export interface FailurePlan {
  readonly status: Extract<DeliveryStatus, 'PENDING' | 'FAILED'>;
  readonly nextAttemptAt: Date;
  /** As tentativas depois desta falha (a que não conta devolve a que o `claim` somou). */
  readonly attempts: number;
  /** Desistiu: vai para a linha do tempo. */
  readonly final: boolean;
}

/** Depois de uma falha: `attempts` já conta a tentativa que falhou (o `claim` somou). */
export function planAfterFailure(failure: FailureClass, attempts: number, now: Date): FailurePlan {
  const later = (ms: number): Date => new Date(now.getTime() + ms);
  const uncounted = Math.max(0, attempts - 1);
  switch (failure) {
    case 'stopped':
      return { status: 'PENDING', nextAttemptAt: now, attempts: uncounted, final: false };
    case 'account':
      return { status: 'PENDING', nextAttemptAt: later(ACCOUNT_WAIT_MS), attempts: uncounted, final: false };
    case 'quota':
      return { status: 'PENDING', nextAttemptAt: later(QUOTA_WAIT_MS), attempts: uncounted, final: false };
    case 'permanent':
      return { status: 'FAILED', nextAttemptAt: now, attempts, final: true };
    case 'retry':
      return attempts >= DELIVERY_MAX_ATTEMPTS
        ? { status: 'FAILED', nextAttemptAt: now, attempts, final: true }
        : { status: 'PENDING', nextAttemptAt: later(deliveryBackoffMs(attempts)), attempts, final: false };
  }
}

/** Terminou bem: um pedido que chegou depois do começo desta tentativa pede outra entrega. */
export function statusAfterSuccess(requestedAt: Date, startedAt: Date | null): Extract<DeliveryStatus, 'PENDING' | 'DELIVERED'> {
  return startedAt !== null && requestedAt.getTime() > startedAt.getTime() ? 'PENDING' : 'DELIVERED';
}

// ─────────────────────────────── A tela ───────────────────────────────

const DECIMAL = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });

/** `3.5 MB`, `1.2 GB` (unidades de 1000, as do Drive). */
export function formatBytes(bytes: number): string {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return unit === 0 ? `${bytes} bytes` : `${DECIMAL.format(value)} ${units[unit] as string}`;
}

function inMinutes(target: Date, now: Date): string {
  const minutes = Math.ceil((target.getTime() - now.getTime()) / 60_000);
  return minutes <= 1 ? 'in a minute' : `in ${minutes} min`;
}

/** O que a tela lê de uma entrega. */
export interface DeliveryRow {
  readonly status: DeliveryStatus;
  readonly attempts: number;
  readonly requestedAt: Date;
  readonly nextAttemptAt: Date;
  readonly lastError: string | null;
  readonly sentBytes: bigint;
  readonly zipBytes: bigint | null;
  readonly driveFolderUrl: string | null;
  readonly deliveredAt: Date | null;
  readonly deliveredBytes: bigint | null;
  readonly deliveredFiles: number | null;
}

export type DeliveryState = 'pending' | 'delivering' | 'delivered' | 'failed';

export interface DeliveryView {
  readonly state: DeliveryState;
  readonly label: string;
  readonly tone: Tone;
  /** A linha de baixo: o progresso, a próxima tentativa com o erro, ou o que foi entregue. */
  readonly detail: string;
  /** A barra (0 a 1) enquanto sobe; `null` no resto. */
  readonly progress: number | null;
  /** A pasta do job no Drive, da última entrega que deu certo (vale enquanto outra roda). */
  readonly folderUrl: string | null;
  /** A tela se atualiza sozinha (subindo, ou pedida há pouco). */
  readonly active: boolean;
}

/** Até quando uma entrega pedida mantém a tela se atualizando sozinha (sem worker, ela para). */
const ACTIVE_PENDING_MS = 10 * 60_000;

export function deliveryView(row: DeliveryRow, now: Date, ago: (date: Date | null, now: Date) => string): DeliveryView {
  const folderUrl = row.driveFolderUrl;
  const delivered = row.deliveredAt === null ? '' : `Last delivered ${ago(row.deliveredAt, now)}.`;
  switch (row.status) {
    case 'DELIVERING': {
      const total = row.zipBytes === null ? 0 : Number(row.zipBytes);
      const sent = Number(row.sentBytes);
      return {
        state: 'delivering',
        label: 'Delivering',
        tone: 'brand',
        detail: total === 0 ? 'Preparing the zip.' : `${formatBytes(sent)} of ${formatBytes(total)} uploaded.`,
        progress: total === 0 ? 0 : Math.min(1, sent / total),
        folderUrl,
        active: true,
      };
    }
    case 'PENDING': {
      const retrying = row.lastError !== null && row.attempts > 0;
      const waiting = row.lastError !== null && row.attempts === 0;
      const when = row.nextAttemptAt.getTime() > now.getTime() ? inMinutes(row.nextAttemptAt, now) : 'soon';
      return {
        state: 'pending',
        label: retrying ? 'Retrying' : 'Waiting',
        tone: retrying || waiting ? 'caution' : 'neutral',
        detail: row.lastError === null ? `Waiting to deliver to Drive. ${delivered}`.trim() : `Trying again ${when}: ${row.lastError}`,
        progress: null,
        folderUrl,
        active: now.getTime() - row.requestedAt.getTime() < ACTIVE_PENDING_MS,
      };
    }
    case 'DELIVERED': {
      const files = row.deliveredFiles ?? 0;
      const bytes = row.deliveredBytes === null ? '' : ` · ${formatBytes(Number(row.deliveredBytes))}`;
      return {
        state: 'delivered',
        label: 'Delivered',
        tone: 'positive',
        detail: `${files} ${files === 1 ? 'file' : 'files'}${bytes} · ${ago(row.deliveredAt, now)}`,
        progress: null,
        folderUrl,
        active: false,
      };
    }
    case 'FAILED':
      return {
        state: 'failed',
        label: 'Delivery failed',
        tone: 'destructive',
        detail: `${row.lastError ?? 'The delivery failed.'} ${delivered}`.trim(),
        progress: null,
        folderUrl,
        active: false,
      };
  }
}

/** O botão de pedir a entrega (dono ou ADMIN): só com o job assentado, frames guardados, e nada rodando. */
export function deliverAction(input: {
  readonly manage: boolean;
  readonly jobStatus: JobStatus;
  readonly storedFiles: number;
  readonly delivery: { readonly status: DeliveryStatus; readonly deliveredAt: Date | null } | null;
}): string | null {
  if (!input.manage || !DELIVERABLE_JOB_STATUS.includes(input.jobStatus) || input.storedFiles === 0) return null;
  const delivery = input.delivery;
  if (delivery !== null && (delivery.status === 'PENDING' || delivery.status === 'DELIVERING')) return null;
  if (delivery !== null) return 'Deliver again';
  return input.jobStatus === 'DONE' ? 'Deliver to Drive' : 'Deliver saved frames';
}
