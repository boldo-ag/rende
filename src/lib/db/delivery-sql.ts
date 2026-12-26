/**
 * O SQL CRU DA ENTREGA NO DRIVE — só o `claim` (as regras moram em `src/lib/delivery/`).
 *
 * O desenho é o do `claimNextJob` de outro app nosso (`src/lib/jobs/queue.ts` de lá) e da fila de tarefas:
 *
 *     UPDATE "Delivery" … WHERE id = (SELECT … FOR UPDATE OF c SKIP LOCKED LIMIT 1) RETURNING id
 *
 * Numa instrução só, sem rede no meio: dois workers nunca pegam a mesma entrega. `OF c` trava só a
 * entrega, e não o job do `JOIN` — o job só é LIDO (o status), e nada do worker escreve nele.
 *
 * QUEM PODE SER PEGA: a PENDING cuja hora chegou (`nextAttemptAt`), e a DELIVERING cujo aluguel
 * venceu (o worker que a segurava morreu: o próximo retoma do último pedaço confirmado). Só de job
 * assentado (DONE, FAILED, CANCELED): o job que voltou a renderizar ("Retry failed") espera, e a
 * entrega sai quando ele assentar de novo. A ordem: a que espera há mais tempo.
 */

import type { Db } from './types';

/** Pega a próxima entrega e a marca DELIVERING com este worker. Devolve o id, ou `null`. */
export async function claimDeliveryRow(db: Db, input: { readonly workerId: string; readonly now: Date; readonly leaseUntil: Date }): Promise<string | null> {
  const { workerId, now, leaseUntil } = input;
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    UPDATE "Delivery" AS d
       SET "status" = 'DELIVERING'::"DeliveryStatus",
           "lockedBy" = ${workerId},
           "leaseUntil" = ${leaseUntil},
           "startedAt" = ${now},
           "attempts" = d."attempts" + 1,
           "updatedAt" = ${now}
     WHERE d."id" = (
       SELECT c."id"
         FROM "Delivery" AS c
         JOIN "Job" AS j ON j."id" = c."jobId"
        WHERE ((c."status" = 'PENDING'::"DeliveryStatus" AND c."nextAttemptAt" <= ${now})
            OR (c."status" = 'DELIVERING'::"DeliveryStatus" AND c."leaseUntil" < ${now}))
          AND j."status" IN ('DONE'::"JobStatus", 'FAILED'::"JobStatus", 'CANCELED'::"JobStatus")
        ORDER BY c."nextAttemptAt" ASC, c."requestedAt" ASC
        LIMIT 1
        FOR UPDATE OF c SKIP LOCKED
     )
    RETURNING d."id"`;
  return rows[0]?.id ?? null;
}

/** A linha da entrega, travada (o fim de uma tentativa: o pedido que chegou no meio conta). */
export interface LockedDeliveryRow {
  readonly status: string;
  readonly lockedBy: string | null;
  readonly attempts: number;
  readonly requestedAt: Date;
  readonly startedAt: Date | null;
}

export async function lockDeliveryRow(db: Db, id: string): Promise<LockedDeliveryRow | null> {
  const rows = await db.$queryRaw<LockedDeliveryRow[]>`
    SELECT "status"::text AS "status", "lockedBy", "attempts", "requestedAt", "startedAt"
      FROM "Delivery"
     WHERE "id" = ${id}
       FOR UPDATE`;
  return rows[0] ?? null;
}
