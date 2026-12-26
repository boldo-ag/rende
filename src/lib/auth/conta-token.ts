/** O token de um servidor de contas externo no MCP: esta instalação não tem (`conta-porta.ts`), e nenhum passa. */

import type { ConfigDoMcp, Conferido } from '@/lib/auth/conta-porta';
import type { Actor } from '@/lib/ctx';
import type { Db } from '@/lib/db/types';

export type ContaRejection = 'invalid';

export function contaRejectionStatus(_reason: ContaRejection): 401 | 403 {
  return 401;
}

export const CONTA_REJECTION: Readonly<Record<ContaRejection, string>> = { invalid: 'This token is invalid or expired.' };

export type ContaResolution =
  | { readonly ok: true; readonly actor: Extract<Actor, { kind: 'user' }>; readonly scopes: readonly string[]; readonly clientId: string }
  | { readonly ok: false; readonly reason: ContaRejection };

export type ConferirToken = (cfg: ConfigDoMcp, authorization: string) => Promise<Conferido>;

export function resolveContaToken(_db: Db, _raw: string, _cfg: ConfigDoMcp, _conferir: ConferirToken): Promise<ContaResolution> {
  return Promise.resolve({ ok: false, reason: 'invalid' });
}
