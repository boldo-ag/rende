/** O que o resto do login pergunta sobre um servidor de contas externo: esta instalação não tem (`conta-porta.ts`). */

import type { Db } from '@/lib/db/types';

import { sessionUserOf } from './session-roles';
import type { SessionUser } from './sessions';

export { contaRoleOf, roleFromConta } from './session-roles';

/** As variáveis que ligariam o login externo. Nenhuma: `mode.ts` fica sempre no de email e senha. */
export const CONTA_ENV_VARS: readonly string[] = [];

export function readContaEnv(_env: Readonly<Record<string, string | undefined>>): null {
  return null;
}

export async function userFromSessao(db: Db, sessao: { readonly userId: string; readonly papeis: readonly string[] }): Promise<SessionUser | null> {
  const user = await db.user.findUnique({ where: { id: sessao.userId }, select: { id: true, email: true, name: true, photoUrl: true, disabledAt: true } });
  return sessionUserOf(user, sessao.papeis);
}
