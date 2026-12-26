/**
 * O `Ctx` de uma request HTTP — a costura entre a borda e as regras (copiado de outro app nosso).
 *
 * POR QUE ELE NÃO MORA NO `route.ts`
 * Duas travas, e as duas dizem a mesma coisa. `eslint.config.mjs` proíbe `src/app/**` de
 * importar `@/lib/db/*`, e `check-layering.mjs` dá 25 linhas de lógica ao handler. Então o
 * handler LITERALMENTE não alcança o cliente Prisma: a composição "singleton do processo +
 * sessão + relógio" acontece aqui dentro.
 *
 * `src/lib/ctx.ts` fica sendo o TIPO e as derivações puras (`withTx`, `requireUser`); este
 * arquivo é a única fábrica que toca processo. Separados porque um teste de regra importa o tipo
 * e não pode arrastar Prisma nem Next junto.
 *
 * Nada aqui produz texto para gente. O 401 vem de `src/lib/errors.ts`.
 */

import { requireSessionUser, toActor, type SessionUser } from '@/lib/auth/session';
import type { Ctx } from '@/lib/ctx';
import { db } from '@/lib/db/client';
import { loadCompany } from '@/lib/farm';
import { serverStorage } from '@/lib/storage/server';

/**
 * O `Ctx` de quem está pedindo, ou `UnauthorizedError` (401) quando não há sessão. Leva o bucket do
 * processo (`serverStorage`, marco 4), ausente quando as `S3_*` faltam.
 *
 * `now` nasce UMA vez por request e é o mesmo instante para toda a cadeia. `request` é opcional
 * só para quem não tem uma (uma tela): quando existe, o `x-request-id` do proxy correlaciona log
 * e resposta de erro.
 */
export async function requestCtx(request?: Request): Promise<Ctx> {
  const user = await requireSessionUser();
  await loadCompany(db);
  return ctxForUser(user, request);
}

/**
 * O mesmo `Ctx`, a partir de uma sessão JÁ LIDA — para quem já leu a sessão e não quer ler o
 * banco duas vezes na mesma request.
 */
export function ctxForUser(user: SessionUser, request?: Request): Ctx {
  return {
    db,
    user: toActor(user),
    now: new Date(),
    requestId: request?.headers.get('x-request-id') ?? undefined,
    storage: serverStorage(),
  };
}

/**
 * O `Ctx` do sistema para uma rota sem sessão e sem token de máquina — hoje só o script da VM da nuvem
 * (`/install/cloud/<código>`, marco 11), que é trancado pelo próprio código.
 */
export function systemCtx(reason: string, request?: Request): Ctx {
  return { db, user: { kind: 'system', reason }, now: new Date(), requestId: request?.headers.get('x-request-id') ?? undefined };
}
