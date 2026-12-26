/**
 * PEDIR A ENTREGA NO DRIVE — o pedido automático (o job ficou DONE) e o da pessoa ("Deliver to
 * Drive", "Deliver again", os frames guardados de um job FAILED ou CANCELED).
 *
 * O PEDIDO SÓ GRAVA A LINHA (`Delivery`, uma por job), dentro da transação de quem pediu e com o job
 * já travado: nenhuma rede, e a trava do job vem antes da linha da entrega (a ordem da fila). Quem
 * entrega é o worker (`src/lib/delivery/deliver.ts`).
 *
 *   - sem entrega, ou com a última entregue/falhada: vira PENDING, com as tentativas zeradas;
 *   - PENDING: o pedido renova a hora (e zera a espera);
 *   - DELIVERING: grava a hora do pedido — quando a entrega em curso terminar, ela vê um pedido mais
 *     novo que o começo dela e volta para PENDING (`statusAfterSuccess`): os frames que mudaram no
 *     meio vão na próxima.
 *
 * O AUTOMÁTICO só sai do DONE (o fim de `recountJob`), e só com frames guardados no R2: um job de
 * agente de mentira sem bucket não pede nada. O FAILED e o CANCELED só entregam pedindo.
 */

import { z } from 'zod';

import { requireJobManager } from '@/lib/auth/permissions';
import { parseInput, runInTx } from '@/lib/command';
import type { Ctx } from '@/lib/ctx';
import { ConflictError, NotFoundError } from '@/lib/errors';
import { recordEvent } from '@/lib/jobs/events';
import { lockJob, QUEUE_TX } from '@/lib/jobs/queue';

import { queueDeliveryLocked, storedOutputCount, type DeliveryRequestResult } from './enqueue';
import { DELIVERABLE_JOB_STATUS } from './state';

export const RequestDeliveryInput = z.object({ number: z.coerce.number().int().positive().max(2_147_483_647) });
export type RequestDeliveryInput = z.input<typeof RequestDeliveryInput>;

export interface RequestDeliveryResult {
  readonly number: number;
  readonly result: DeliveryRequestResult;
}

/** A pessoa pede a entrega (`POST /api/jobs/12/deliver`). Dono ou ADMIN, com o job assentado. */
export async function requestDelivery(ctx: Ctx, input: unknown): Promise<RequestDeliveryResult> {
  const { number } = parseInput(RequestDeliveryInput, input);
  const job = await ctx.db.job.findUnique({ where: { number, deletedAt: null }, select: { id: true, ownerId: true } });
  if (job === null) throw new NotFoundError('Job', `#${number}`, { hint: 'Check the job number in the Jobs list.' });
  requireJobManager(ctx.user, job);
  return runInTx(
    ctx,
    async (tx) => {
      const status = await lockJob(tx, job.id);
      if (!DELIVERABLE_JOB_STATUS.includes(status)) {
        throw new ConflictError('JOB_NOT_FINISHED', 'This job is still going. Its frames go to Drive by themselves when it is done.');
      }
      const files = await storedOutputCount(tx, job.id);
      if (files === 0) throw new ConflictError('NOTHING_TO_DELIVER', 'No rendered frames are stored for this job, so there is nothing to deliver.');
      const result = await queueDeliveryLocked(tx, job.id, true);
      const message =
        result === 'again-after-current'
          ? 'Asked to deliver to Drive again when the current delivery ends.'
          : status === 'DONE'
            ? 'Asked to deliver to Drive.'
            : `Asked to deliver the ${files} saved files to Drive.`;
      await recordEvent(tx, { jobId: job.id, kind: 'delivery.requested', message });
      return { number, result };
    },
    { ...QUEUE_TX, label: 'delivery.request' },
  );
}
