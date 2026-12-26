/**
 * A costura HTTP dos route handlers: o `Ctx`, a resposta de erro e a leitura do corpo (copiado
 * de outro app nosso).
 *
 * O route handler valida, chama uma regra e serializa — nada mais — e nenhuma das três coisas
 * acontece sem montar um `Ctx` antes. Montá-lo dentro de cada handler seriam quatro linhas
 * repetidas em todo endpoint; repetidas é como elas divergem.
 *
 * A FÁBRICA DO `Ctx` é `src/lib/request-ctx.ts`; este arquivo só estreita o ator e cuida das duas
 * pontas HTTP: transformar qualquer throw em `Response`, e ler o corpo.
 *
 * ESTE ARQUIVO NÃO IMPORTA `next/`. `Request` e `Response` são globais do runtime.
 */

import { requireUser, type Actor, type Ctx } from '@/lib/ctx';
import { toErrorResponse, ValidationError } from '@/lib/errors';
import { requestCtx as sessionCtx } from '@/lib/request-ctx';

/**
 * O `Ctx` de uma request autenticada, com o ator já estreitado para pessoa — para a tela ler
 * `ctx.user.id` e `ctx.user.role` sem um `if (kind === 'user')`.
 */
export type UserCtx = Ctx & { user: Extract<Actor, { kind: 'user' }> };

/**
 * `requestCtx` de `src/lib/request-ctx.ts` com o ator provado. Não há cast: `requireUser` é a
 * checagem de verdade, e o retorno dela é o que entra no campo.
 */
export async function requestCtx(request?: Request): Promise<UserCtx> {
  const ctx = await sessionCtx(request);
  return { ...ctx, user: requireUser(ctx) };
}

/**
 * O corpo inteiro do `catch` de um route handler. `toErrorResponse` já escolheu status, código
 * e hint — aqui só sobra virar `Response`.
 */
export function errorResponse(error: unknown): Response {
  const { status, body } = toErrorResponse(error, (unexpected) => console.error('[api] unexpected error', unexpected));
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

/** A resposta JSON da API: sempre `no-store` (estado da fila não se guarda em cache). */
export function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

/**
 * O JSON da request, ou um 422 que ensina. `request.json()` estoura `SyntaxError` num corpo
 * malformado — que viraria 500 para quem só digitou uma vírgula a mais.
 */
export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch (caught) {
    throw new ValidationError('Send a JSON body.', [], { cause: caught });
  }
}
