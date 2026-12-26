/**
 * DE UM HEADER `Authorization` A UM `Ctx` — quem chama o `/api/mcp` (16/10/2026, o de outro app nosso).
 *
 * Duas credenciais, a mesma pessoa no fim:
 *  - o token pessoal (`rende_p_…`, `src/lib/auth/api-token.ts`): o Claude Code, com `--header`;
 *  - o token da Conta (`src/lib/auth/conta-token.ts`): o app do Claude, depois do OAuth com ela.
 * Quem decide o caminho é o EMISSOR (um JWT da Conta vai para a Conta), sem conferir nada antes.
 *
 * POR REQUEST, NUNCA POR PROCESSO: várias pessoas dividem o mesmo processo Node.
 */

import { resolveApiToken, stampApiToken } from '@/lib/auth/api-token';
import { CONTA_REJECTION, contaRejectionStatus, resolveContaToken, type ConferirToken } from '@/lib/auth/conta-token';
import { conferirToken, pareceTokenDaConta, type ConfigDoMcp } from '@/lib/auth/conta-porta';
import type { Ctx } from '@/lib/ctx';
import type { Db } from '@/lib/db/types';
import { loadCompany } from '@/lib/farm';
import type { Storage } from '@/lib/storage/s3';

import { conectorDaConta } from './conector';

/** O que as ferramentas precisam saber de quem chama, a cada chamada. */
export interface McpCaller {
  readonly ctx: Ctx;
  /** Os escopos do token da Conta; vazio = o token pessoal, que pode tudo que o dono pode. */
  readonly scopes: readonly string[];
  /** A chave da cota: a credencial, não a pessoa. */
  readonly quotaKey: string;
}

/** O conector pela Conta, injetável: o teste não depende de JWKS nem de rede. */
export interface ContaNoConector {
  readonly config: () => ConfigDoMcp | null;
  readonly conferir: ConferirToken;
}

const CONTA_DE_VERDADE: ContaNoConector = { config: conectorDaConta, conferir: (cfg, authorization) => conferirToken(cfg, authorization) };

export type CallerRejection =
  | { readonly kind: 'no-credential' }
  /** 401 `invalid_token`: o cliente renova e tenta de novo. */
  | { readonly kind: 'invalid-token'; readonly reason: string; readonly detail: string }
  /** 403: o token vale, mas o Rende recusa quem ele é. */
  | { readonly kind: 'forbidden'; readonly reason: string; readonly detail: string };

export type CallerResolution = { readonly ok: true; readonly caller: McpCaller; readonly stamp: () => Promise<void> } | { readonly ok: false; readonly rejection: CallerRejection };

/** O token cru do header, ou `null`. */
export function bearerFrom(headers: Headers): string | null {
  const raw = headers.get('authorization');
  if (raw === null) return null;
  const [scheme, ...rest] = raw.trim().split(/\s+/u);
  if (scheme === undefined || scheme.toLowerCase() !== 'bearer') return null;
  const value = rest.join(' ').trim();
  return value === '' ? null : value;
}

const PAT_REJECTION: Readonly<Record<string, string>> = {
  malformed: 'The Authorization header does not carry a Rende token (rende_p_...).',
  unknown: 'This token is not known here. Create one in Rende: account menu › Use Rende in Claude.',
  revoked: 'This token was revoked. Create a new one in Rende.',
  'user-disabled': 'The account that owns this token is turned off in Rende.',
};

export async function resolveMcpCaller(db: Db, headers: Headers, now: Date, options: { requestId?: string; storage?: Storage; conta?: ContaNoConector } = {}): Promise<CallerResolution> {
  const raw = bearerFrom(headers);
  if (raw === null) return { ok: false, rejection: { kind: 'no-credential' } };
  await loadCompany(db);
  const base = { db, now, ...(options.requestId === undefined ? {} : { requestId: options.requestId }), ...(options.storage === undefined ? {} : { storage: options.storage }) };

  const conta = options.conta ?? CONTA_DE_VERDADE;
  const pelaConta = conta.config();
  if (pelaConta !== null && pareceTokenDaConta(pelaConta, `Bearer ${raw}`)) {
    const out = await resolveContaToken(db, raw, pelaConta, conta.conferir);
    if (!out.ok) {
      const kind = contaRejectionStatus(out.reason) === 401 ? 'invalid-token' : 'forbidden';
      return { ok: false, rejection: { kind, reason: CONTA_REJECTION[out.reason], detail: out.reason } };
    }
    return { ok: true, caller: { ctx: { ...base, user: out.actor }, scopes: out.scopes, quotaKey: `conta:${out.actor.id}:${out.clientId}` }, stamp: () => Promise.resolve() };
  }

  const out = await resolveApiToken(db, raw);
  if (!out.ok) return { ok: false, rejection: { kind: 'invalid-token', reason: PAT_REJECTION[out.reason] ?? 'This token was rejected.', detail: out.reason } };
  return { ok: true, caller: { ctx: { ...base, user: out.actor }, scopes: [], quotaKey: `pat:${out.tokenId}` }, stamp: () => stampApiToken(db, out.tokenId, now) };
}
