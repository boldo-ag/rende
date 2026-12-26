/**
 * OS LINKS DE USO ÚNICO do login próprio (etapa 8b): o Setup da primeira conta, o convite e a senha nova. 32 bytes
 * aleatórios; o banco guarda só o SHA-256. O link aparece uma vez, para quem o criou.
 */

import { createHash, randomBytes } from 'node:crypto';

import { actorUserId, type Ctx } from '@/lib/ctx';
import type { AccessLinkKind, Role } from '@/lib/db/types';
import { ConflictError } from '@/lib/errors';

const HOUR_MS = 3_600_000;
/** O convite, o Setup e a senha nova que um admin entrega na mão. */
export const LINK_MS = 7 * 24 * HOUR_MS;
/** O "Forgot your password?" que chega por email. */
export const EMAILED_RESET_MS = HOUR_MS;

const hashOf = (token: string): string => createHash('sha256').update(token).digest('hex');

export interface NewLink {
  readonly kind: AccessLinkKind;
  readonly email?: string;
  readonly name?: string | null;
  readonly role?: Role;
  readonly userId?: string;
  readonly validMs?: number;
}

export interface CreatedLink {
  readonly id: string;
  readonly url: string;
  readonly expiresAt: Date;
}

function linkUrl(kind: AccessLinkKind, token: string): string {
  const origin = (process.env['AUTH_URL'] ?? '').trim().replace(/\/+$/u, '');
  return kind === 'SETUP' ? `${origin}/setup?code=${token}` : `${origin}/link/${token}`;
}

/** Cria o link e devolve o endereço inteiro: a única vez que o código existe fora de quem o recebeu. */
export async function createLink(ctx: Ctx, link: NewLink): Promise<CreatedLink> {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(ctx.now.getTime() + (link.validMs ?? LINK_MS));
  const row = await ctx.db.accessLink.create({
    data: {
      kind: link.kind,
      tokenHash: hashOf(token),
      email: link.email ?? null,
      name: link.name ?? null,
      role: link.role ?? null,
      userId: link.userId ?? null,
      createdById: actorUserId(ctx.user),
      expiresAt,
      createdAt: ctx.now,
    },
    select: { id: true },
  });
  return { id: row.id, url: linkUrl(link.kind, token), expiresAt };
}

/** O link do código, se ainda vale. O de senha nova de uma pessoa desligada não vale. */
export async function findLink(ctx: Ctx, token: string) {
  if (token === '' || token.length > 200) return null;
  return ctx.db.accessLink.findFirst({
    where: { tokenHash: hashOf(token), usedAt: null, expiresAt: { gt: ctx.now }, OR: [{ userId: null }, { user: { disabledAt: null } }] },
    include: { user: { select: { id: true, email: true, name: true, role: true } } },
  });
}

export type LiveLink = NonNullable<Awaited<ReturnType<typeof findLink>>>;

export function deadLink(): ConflictError {
  return new ConflictError('LINK_NOT_VALID', 'This link is not valid anymore.', { hint: 'Ask an admin for a new one.' });
}

/** Gasta o link, dentro da transação de quem o usa: de dois ao mesmo tempo, só um passa. */
export async function spendLink(ctx: Ctx, id: string): Promise<void> {
  const { count } = await ctx.db.accessLink.updateMany({ where: { id, usedAt: null, expiresAt: { gt: ctx.now } }, data: { usedAt: ctx.now } });
  if (count !== 1) throw deadLink();
}
