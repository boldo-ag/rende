/**
 * O `Ctx` de uma chamada do agente — a costura entre a rota e as regras (o par do
 * `src/lib/request-ctx.ts`, que faz o mesmo para a pessoa logada).
 *
 * Mora aqui, e não no `route.ts`, pelo mesmo motivo de lá: `src/app/**` não alcança o cliente
 * Prisma. Aqui se junta o singleton do processo, o token do cabeçalho, os tempos do ambiente
 * (`RENDE_LEASE_SECONDS`) e o bucket (marco 4: o link da cena no `claim` e o `upload-urls`).
 */

import { db } from '@/lib/db/client';
import { serverStorage } from '@/lib/storage/server';

import { authenticateMachine } from './auth';
import type { AgentCtx } from './context';
import { agentTiming } from './timing';

/** O `Ctx` da máquina dona do token, ou 401. Chamado ANTES de ler o corpo. */
export async function agentCtx(request: Request): Promise<AgentCtx> {
  const now = new Date();
  const user = await authenticateMachine(db, request.headers.get('authorization'), now);
  return { db, user, now, requestId: request.headers.get('x-request-id') ?? undefined, timing: agentTiming(), storage: serverStorage() };
}
