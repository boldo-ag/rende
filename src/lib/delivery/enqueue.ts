/**
 * O PEDIDO DE ENTREGA, na transação de quem pede — a linha da entrega (`Delivery`) e mais nada. Mora
 * à parte de `request.ts` porque `recountJob` (`src/lib/jobs/queue.ts`) chama o automático, e
 * `request.ts` importa a fila: assim não há ciclo. As regras do pedido estão em `request.ts`.
 */

import { actorUserId, type Ctx } from '@/lib/ctx';
import type { DeliveryStatus } from '@/lib/db/types';
import { farmOf } from '@/lib/farm';

/** O que o pedido fez: abriu uma rodada, renovou a que espera, ou marcou a que roda para repetir. */
export type DeliveryRequestResult = 'queued' | 'renewed' | 'again-after-current';

/** Quantos arquivos do job estão guardados no R2 (os que entram no zip). */
export async function storedOutputCount(ctx: Ctx, jobId: string): Promise<number> {
  return ctx.db.outputFile.count({ where: { jobId, key: { not: null } } });
}

/** O pedido, com o job JÁ travado por quem chama. */
export async function queueDeliveryLocked(ctx: Ctx, jobId: string, manual: boolean): Promise<DeliveryRequestResult> {
  const requestedById = actorUserId(ctx.user);
  const current = await ctx.db.delivery.findUnique({ where: { jobId }, select: { status: true } });
  const fresh = { requestedAt: ctx.now, manual, requestedById };
  if (current === null) {
    await ctx.db.delivery.create({ data: { jobId, status: 'PENDING', nextAttemptAt: ctx.now, ...fresh } });
    return 'queued';
  }
  const status: DeliveryStatus = current.status;
  if (status === 'DELIVERING') {
    await ctx.db.delivery.update({ where: { jobId }, data: fresh });
    return 'again-after-current';
  }
  await ctx.db.delivery.update({ where: { jobId }, data: { ...fresh, status: 'PENDING', attempts: 0, nextAttemptAt: ctx.now, lastError: null } });
  return status === 'PENDING' ? 'renewed' : 'queued';
}

/** O automático, do fim de `recountJob` (o job acabou de ficar DONE, e está travado). */
export async function queueDeliveryOnDone(ctx: Ctx, jobId: string): Promise<void> {
  // Sem o Drive (etapa 8a), nada a entregar: o job pronto se baixa pelo painel.
  if (!farmOf().drive) return;
  if ((await storedOutputCount(ctx, jobId)) === 0) return;
  await queueDeliveryLocked(ctx, jobId, false);
}
