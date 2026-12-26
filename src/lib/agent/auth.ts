/**
 * QUEM É A MÁQUINA — o token de `Authorization: Bearer rende_m_…` vira o ator `machine`.
 *
 * Toda rota de `/api/agent/*` chama isto ANTES de ler o corpo: o `src/proxy.ts` deixa o caminho
 * passar sem cookie, e a porta de verdade é esta. A busca é pelo SHA-256 (`hash` único): o token
 * cru nunca chega ao banco, nem ao log.
 *
 * Recusas (todas 401, com a frase de cada uma — quem lê é quem instala o agente, e a máquina dele
 * já sabe que existe): sem token, formato errado, token que o banco não conhece, revogado, vencido.
 * Máquina DESLIGADA autentica: ela termina a tarefa que tem; só não recebe outra (`claimTask`).
 */

import type { MachineActor } from '@/lib/ctx';
import type { Db } from '@/lib/db/types';
import { UnauthorizedError } from '@/lib/errors';

import { bearerToken, hashMachineToken, isMachineTokenShape } from './token';

const HINT = 'Give the machine a new token in Machines (admin) and put it in the agent config.';

function refuse(message: string): UnauthorizedError {
  return new UnauthorizedError(message, { hint: HINT });
}

/** O `lastUsedAt` do token é carimbado no máximo uma vez por minuto (não uma escrita por sinal de vida). */
const STAMP_EVERY_MS = 60_000;

export async function authenticateMachine(db: Db, authorization: string | null, now: Date): Promise<MachineActor> {
  const token = bearerToken(authorization);
  if (token === null) throw refuse('This route needs a machine token (Authorization: Bearer rende_m_…).');
  if (!isMachineTokenShape(token)) throw refuse('This is not a Rende machine token.');

  const row = await db.machineToken.findUnique({
    where: { hash: hashMachineToken(token) },
    select: { id: true, revokedAt: true, expiresAt: true, lastUsedAt: true, machine: { select: { id: true, name: true } } },
  });
  if (row === null) throw refuse('This machine token is not valid.');
  if (row.revokedAt !== null) throw refuse('This machine token was revoked.');
  if (row.expiresAt !== null && row.expiresAt.getTime() <= now.getTime()) throw refuse('This machine token has expired.');

  if (row.lastUsedAt === null || now.getTime() - row.lastUsedAt.getTime() > STAMP_EVERY_MS) {
    // Carimbo perdido não derruba o pedido: ele só responde "este token ainda é usado?".
    await db.machineToken.update({ where: { id: row.id }, data: { lastUsedAt: now } }).catch(() => undefined);
  }
  return { kind: 'machine', id: row.machine.id, name: row.machine.name };
}
