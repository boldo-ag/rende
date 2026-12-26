/**
 * OS PAPÉIS DA SESSÃO — o que os dois logins dividem (a Conta e o de email e senha): a tabela da sessão guarda o papel
 * como a Conta o diz. Mora fora de `conta-regras.ts` porque os dois usam.
 */

import type { Role } from '@/lib/db/types';

import type { SessionUser } from './sessions';

/**
 * Os papéis do app `rende` na Conta (o `criar-apps.ts` de lá: `admin` e `artista` em 13/10/2026,
 * `locador` no marco 7), por papel do Rende.
 */
export const CONTA_ROLES: Readonly<Record<Role, string>> = { ADMIN: 'admin', ARTIST: 'artista', LESSOR: 'locador' };

/** O papel do Rende a partir dos papéis que a Conta manda para o app `rende`. Admin vence artista, que vence locador. */
export function roleFromConta(papeis: readonly string[]): Role | null {
  if (papeis.includes(CONTA_ROLES.ADMIN)) return 'ADMIN';
  if (papeis.includes(CONTA_ROLES.ARTIST)) return 'ARTIST';
  if (papeis.includes(CONTA_ROLES.LESSOR)) return 'LESSOR';
  return null;
}

/** O caminho de volta (o `dev:session` grava na sessão o papel como a Conta o diria). */
export function contaRoleOf(role: Role): string {
  return CONTA_ROLES[role];
}

/** A linha do `User` que a sessão precisa. */
export interface SessionUserRow {
  readonly id: string;
  readonly email: string;
  readonly name: string | null;
  readonly photoUrl?: string | null;
  readonly disabledAt: Date | null;
}

/**
 * A pessoa da sessão, ou `null`. O papel vem dos PAPÉIS DA SESSÃO (os que a Conta confirmou nos
 * últimos 10 minutos), e não da linha do banco: tirar o admin na Conta vale aqui sem esperar
 * ninguém entrar de novo. Pessoa desligada no Rende, ou sem papel, não entra.
 */
export function sessionUserOf(user: SessionUserRow | null, papeis: readonly string[]): SessionUser | null {
  if (user === null || user.disabledAt !== null) return null;
  const role = roleFromConta(papeis);
  return role === null ? null : { id: user.id, email: user.email, name: user.name, role, photo: user.photoUrl ?? null };
}
