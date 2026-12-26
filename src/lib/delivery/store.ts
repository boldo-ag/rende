/**
 * O ESTADO DA ENTREGA NO BANCO, do lado do worker: pegar a próxima, renovar o aluguel, guardar a
 * sessão do Drive e o ponto de retomada a cada pedaço, e assentar no fim (entregue ou falhou).
 *
 * As regras da 0.8.1 valem aqui: NENHUMA rede dentro de transação (a sessão, o zip e a conferência
 * acontecem entre uma escrita e outra), e cada escrita é uma instrução curta na linha da entrega —
 * a linha do job nunca é escrita pelo worker. Só o fim de uma tentativa abre uma transação: trava a
 * linha da entrega (para ver o pedido que chegou no meio), grava e põe o evento na linha do tempo.
 *
 * Toda escrita confere que a entrega ainda é DESTE worker (`lockedBy`, status DELIVERING): o worker
 * que perdeu o aluguel (ficou 2 min sem renovar) não grava por cima de quem a pegou depois.
 */

import { runInTx } from '@/lib/command';
import type { Ctx } from '@/lib/ctx';
import { claimDeliveryRow, lockDeliveryRow } from '@/lib/db/delivery-sql';
import { JSON_NULL, type Db, type Prisma } from '@/lib/db/types';
import { recordEvent } from '@/lib/jobs/events';

import { DELIVERY_LEASE_MS, planAfterFailure, statusAfterSuccess, type FailureClass, type FailurePlan } from './state';
import { packCrcs, unpackCrcs, type ZipCheckpoint } from './zip';

/** Uma entrega pega pelo worker, com o que a tentativa anterior deixou para retomar. */
export interface ClaimedDelivery {
  readonly id: string;
  readonly jobId: string;
  readonly attempts: number;
  readonly manual: boolean;
  readonly requestedAt: Date;
  readonly startedAt: Date;
  readonly sessionUrl: string | null;
  readonly targetFileId: string | null;
  readonly manifestHash: string | null;
  readonly zipBytes: number | null;
  readonly sentBytes: number;
  readonly checkpoint: ZipCheckpoint | null;
  readonly driveFileId: string | null;
  readonly driveFolderId: string | null;
}

/** O ponto de retomada no banco: o byte, os CRCs empacotados (base64) e o CRC parcial. */
function checkpointJson(checkpoint: ZipCheckpoint): Prisma.InputJsonValue {
  return { offset: checkpoint.offset, crcs: packCrcs(checkpoint.crcs), partial: checkpoint.partialCrc };
}

function checkpointFrom(raw: unknown): ZipCheckpoint | null {
  const value = (raw ?? null) as { offset?: unknown; crcs?: unknown; partial?: unknown } | null;
  if (value === null || typeof value.offset !== 'number' || typeof value.crcs !== 'string' || typeof value.partial !== 'number') return null;
  try {
    return { offset: value.offset, crcs: unpackCrcs(value.crcs), partialCrc: value.partial };
  } catch {
    return null;
  }
}

/** Pega a próxima entrega (ou a de um worker que morreu), e lê o que ela tem para retomar. */
export async function claimDelivery(db: Db, workerId: string, now: Date): Promise<ClaimedDelivery | null> {
  const id = await claimDeliveryRow(db, { workerId, now, leaseUntil: new Date(now.getTime() + DELIVERY_LEASE_MS) });
  if (id === null) return null;
  const row = await db.delivery.findUniqueOrThrow({ where: { id } });
  return {
    id: row.id,
    jobId: row.jobId,
    attempts: row.attempts,
    manual: row.manual,
    requestedAt: row.requestedAt,
    startedAt: row.startedAt ?? now,
    sessionUrl: row.sessionUrl,
    targetFileId: row.targetFileId,
    manifestHash: row.manifestHash,
    zipBytes: row.zipBytes === null ? null : Number(row.zipBytes),
    sentBytes: Number(row.sentBytes),
    checkpoint: checkpointFrom(row.checkpoint),
    driveFileId: row.driveFileId,
    driveFolderId: row.driveFolderId,
  };
}

function mine(id: string, workerId: string): Prisma.DeliveryWhereInput {
  return { id, lockedBy: workerId, status: 'DELIVERING' };
}

/** Renova o aluguel. `false`: a entrega não é mais deste worker (pare). */
export async function renewDeliveryLease(db: Db, id: string, workerId: string, now: Date): Promise<boolean> {
  const { count } = await db.delivery.updateMany({ where: mine(id, workerId), data: { leaseUntil: new Date(now.getTime() + DELIVERY_LEASE_MS) } });
  return count === 1;
}

export interface SessionRecord {
  readonly sessionUrl: string | null;
  readonly targetFileId: string | null;
  readonly manifestHash: string;
  readonly zipBytes: number;
  readonly fileCount: number;
  readonly driveFolderId: string;
  readonly checkpoint: ZipCheckpoint;
  readonly sentBytes: number;
}

/** Guarda a sessão nova do Drive (ou a falta dela), o zip que ela vai receber e o ponto de partida. */
export async function saveDeliverySession(db: Db, id: string, workerId: string, now: Date, record: SessionRecord): Promise<boolean> {
  const { count } = await db.delivery.updateMany({
    where: mine(id, workerId),
    data: {
      sessionUrl: record.sessionUrl,
      targetFileId: record.targetFileId,
      manifestHash: record.manifestHash,
      zipBytes: BigInt(record.zipBytes),
      fileCount: record.fileCount,
      driveFolderId: record.driveFolderId,
      checkpoint: checkpointJson(record.checkpoint),
      sentBytes: BigInt(record.sentBytes),
      leaseUntil: new Date(now.getTime() + DELIVERY_LEASE_MS),
    },
  });
  return count === 1;
}

/** O dia (UTC) do total de upload. */
export function utcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

/** Soma bytes ao total do dia e devolve o total. */
export async function addDriveBytes(db: Db, now: Date, bytes: number): Promise<number> {
  const day = utcDay(now);
  const row = await db.driveUploadDay.upsert({ where: { day }, create: { day, bytes: BigInt(bytes) }, update: { bytes: { increment: BigInt(bytes) } }, select: { bytes: true } });
  return Number(row.bytes);
}

/** O total que subiu para o Drive no dia (UTC) de `now`. */
export async function driveBytesOn(db: Db, now: Date): Promise<number> {
  const row = await db.driveUploadDay.findUnique({ where: { day: utcDay(now) }, select: { bytes: true } });
  return row === null ? 0 : Number(row.bytes);
}

/** Um pedaço confirmado: o byte, o ponto de retomada, o aluguel e o total do dia. */
export async function saveDeliveryProgress(db: Db, id: string, workerId: string, now: Date, progress: { readonly sentBytes: number; readonly checkpoint: ZipCheckpoint; readonly newBytes: number }): Promise<boolean> {
  const { count } = await db.delivery.updateMany({
    where: mine(id, workerId),
    data: { sentBytes: BigInt(progress.sentBytes), checkpoint: checkpointJson(progress.checkpoint), leaseUntil: new Date(now.getTime() + DELIVERY_LEASE_MS) },
  });
  if (progress.newBytes > 0) await addDriveBytes(db, now, progress.newBytes);
  return count === 1;
}

export interface DeliveredZip {
  readonly fileId: string;
  readonly folderId: string;
  readonly folderUrl: string;
  readonly zipName: string;
  readonly bytes: number;
  readonly files: number;
}

const NO_SESSION = { sessionUrl: null, targetFileId: null, manifestHash: null, zipBytes: null, fileCount: null, sentBytes: BigInt(0), checkpoint: JSON_NULL } as const;

/**
 * O zip está no Drive, conferido. DELIVERED — ou PENDING, se alguém pediu de novo durante a
 * tentativa (os frames podem ter mudado). Devolve o status, ou `null` se a entrega não era mais nossa.
 */
export async function finishDelivery(ctx: Ctx, claimed: ClaimedDelivery, workerId: string, zip: DeliveredZip, message: string): Promise<'DELIVERED' | 'PENDING' | null> {
  return runInTx(
    ctx,
    async (tx) => {
      const row = await lockDeliveryRow(tx.db, claimed.id);
      if (row === null || row.status !== 'DELIVERING' || row.lockedBy !== workerId) return null;
      const status = statusAfterSuccess(row.requestedAt, row.startedAt);
      await tx.db.delivery.update({
        where: { id: claimed.id },
        data: {
          ...NO_SESSION,
          status,
          attempts: 0,
          nextAttemptAt: tx.now,
          lastError: null,
          lockedBy: null,
          leaseUntil: null,
          driveFileId: zip.fileId,
          driveFolderId: zip.folderId,
          driveFolderUrl: zip.folderUrl,
          deliveredBytes: BigInt(zip.bytes),
          deliveredFiles: zip.files,
          deliveredAt: tx.now,
        },
      });
      await recordEvent(tx, { jobId: claimed.jobId, kind: 'delivery.done', message, data: { fileId: zip.fileId, folderId: zip.folderId, bytes: zip.bytes, files: zip.files } });
      return status;
    },
    { label: 'delivery.finish', maxWait: 10_000, timeout: 20_000 },
  );
}

/**
 * A tentativa falhou: o que fazer (`planAfterFailure`) e a frase. A sessão e o ponto de retomada
 * ficam (a próxima continua), menos na falha que não se repete. Desistir vai para a linha do tempo.
 */
export async function failDelivery(ctx: Ctx, claimed: ClaimedDelivery, workerId: string, failure: FailureClass, error: string): Promise<FailurePlan | null> {
  return runInTx(
    ctx,
    async (tx) => {
      const row = await lockDeliveryRow(tx.db, claimed.id);
      if (row === null || row.status !== 'DELIVERING' || row.lockedBy !== workerId) return null;
      const plan = planAfterFailure(failure, row.attempts, tx.now);
      // Um pedido que chegou no meio de uma tentativa que desistiu: a rodada nova começa já.
      const again = plan.final && row.startedAt !== null && row.requestedAt.getTime() > row.startedAt.getTime();
      const said = error.slice(0, 500);
      await tx.db.delivery.update({
        where: { id: claimed.id },
        data: {
          // A sessão e o ponto de retomada ficam para a próxima tentativa, menos no que não se repete.
          ...(failure === 'permanent' ? NO_SESSION : {}),
          status: again ? 'PENDING' : plan.status,
          attempts: again ? 0 : plan.attempts,
          nextAttemptAt: again ? tx.now : plan.nextAttemptAt,
          lastError: said,
          lockedBy: null,
          leaseUntil: null,
        },
      });
      if (plan.final) {
        await recordEvent(tx, { jobId: claimed.jobId, kind: 'delivery.failed', message: `Couldn't deliver to Drive: ${said}`, data: { attempts: row.attempts, failure } });
      }
      return plan;
    },
    { label: 'delivery.fail', maxWait: 10_000, timeout: 20_000 },
  );
}
