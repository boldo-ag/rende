/**
 * O TOKEN PESSOAL DO MCP (16/10/2026) — cunhar, guardar, resolver e revogar (o desenho de outro app nosso,
 * `src/lib/auth/api-token.ts` de lá, enxugado).
 *
 * O token é a pessoa: quem chega no `/api/mcp` com ele age como o dono, com os mesmos poderes (o admin liga
 * máquina na nuvem; a artista mexe só nos jobs dela). Sem escopo: o Rende não tem um segundo consumidor que
 * precise de menos.
 *
 * `rende_p_` + 32 bytes de `randomBytes` em base64url: 256 bits de verdade, então SHA-256 basta (a mesma
 * prática do token de máquina, `src/lib/agent/token.ts`). O prefixo é o que faz um scanner de segredo
 * reconhecer o token colado por engano. O valor cru aparece UMA vez (`createApiToken`); o banco guarda o hash
 * e um prefixo curto, para a lista.
 */

import { createHash, randomBytes } from 'node:crypto';

import { z } from 'zod';

import { parseInput } from '@/lib/command';
import { requireUser, type Actor, type Ctx } from '@/lib/ctx';
import type { Db } from '@/lib/db/types';
import { NotFoundError } from '@/lib/errors';

export const API_TOKEN_PREFIX = 'rende_p_';
const SHOWN_PREFIX = API_TOKEN_PREFIX.length + 4;

export function hashApiToken(raw: string): string {
  return createHash('sha256').update(raw.trim(), 'utf8').digest('hex');
}

export type ApiTokenRejection = 'malformed' | 'unknown' | 'revoked' | 'user-disabled';

export type ApiTokenResolution = { readonly ok: true; readonly actor: Extract<Actor, { kind: 'user' }>; readonly tokenId: string } | { readonly ok: false; readonly reason: ApiTokenRejection };

/** Token cru → a pessoa, ou o motivo (a borda escolhe a frase). */
export async function resolveApiToken(db: Db, raw: string): Promise<ApiTokenResolution> {
  const trimmed = raw.trim();
  if (!trimmed.startsWith(API_TOKEN_PREFIX) || trimmed.length < API_TOKEN_PREFIX.length + 40) return { ok: false, reason: 'malformed' };
  const row = await db.apiToken.findUnique({
    where: { tokenHash: hashApiToken(trimmed) },
    select: { id: true, revokedAt: true, user: { select: { id: true, email: true, role: true, disabledAt: true } } },
  });
  if (row === null) return { ok: false, reason: 'unknown' };
  if (row.revokedAt !== null) return { ok: false, reason: 'revoked' };
  if (row.user.disabledAt !== null) return { ok: false, reason: 'user-disabled' };
  return { ok: true, actor: { kind: 'user', id: row.user.id, email: row.user.email, role: row.user.role }, tokenId: row.id };
}

/** Quando o token foi usado pela última vez (a lista mostra). Falha em silêncio: não derruba a chamada. */
export async function stampApiToken(db: Db, tokenId: string, now: Date): Promise<void> {
  try {
    await db.apiToken.update({ where: { id: tokenId }, data: { lastUsedAt: now } });
  } catch {
    // De propósito: um carimbo perdido não pode derrubar o que o token fez.
  }
}

// ─────────────────────────────── A tela "Use Rende in Claude" ───────────────────────────────

export const CreateApiTokenInput = z.object({ name: z.string().trim().min(1, 'Give the token a name.').max(80) });

export interface CreatedApiToken {
  readonly id: string;
  /** O token cru: aparece aqui e em nenhum outro lugar. */
  readonly token: string;
  readonly prefix: string;
}

export async function createApiToken(ctx: Ctx, input: unknown): Promise<CreatedApiToken> {
  const { name } = parseInput(CreateApiTokenInput, input);
  const owner = requireUser(ctx);
  const token = `${API_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
  const prefix = token.slice(0, SHOWN_PREFIX);
  const row = await ctx.db.apiToken.create({ data: { userId: owner.id, name, tokenHash: hashApiToken(token), prefix, createdAt: ctx.now }, select: { id: true } });
  return { id: row.id, token, prefix };
}

export interface ApiTokenRow {
  readonly id: string;
  readonly name: string;
  readonly prefix: string;
  readonly createdAt: Date;
  readonly lastUsedAt: Date | null;
}

/** Os tokens vivos de quem olha (cada pessoa vê só os dela). */
export async function listApiTokens(ctx: Ctx): Promise<ApiTokenRow[]> {
  const owner = requireUser(ctx);
  return ctx.db.apiToken.findMany({ where: { userId: owner.id, revokedAt: null }, orderBy: { createdAt: 'desc' }, select: { id: true, name: true, prefix: true, createdAt: true, lastUsedAt: true } });
}

export const RevokeApiTokenInput = z.object({ id: z.string().trim().min(1).max(64) });

/** Revogar: o token para de valer na hora. Só o dono. */
export async function revokeApiToken(ctx: Ctx, input: unknown): Promise<{ readonly id: string }> {
  const { id } = parseInput(RevokeApiTokenInput, input);
  const owner = requireUser(ctx);
  const updated = await ctx.db.apiToken.updateMany({ where: { id, userId: owner.id, revokedAt: null }, data: { revokedAt: ctx.now } });
  if (updated.count === 0) throw new NotFoundError('Token', id);
  return { id };
}
