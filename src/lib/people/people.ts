/**
 * AS PESSOAS DA FARM (22/12/2026, etapa 8b) — Settings › People: convidar, mudar o papel, desligar, dar uma senha nova e
 * passar a conta master. Só o admin, e só no login próprio: com a Conta, quem cuida disso é ela.
 *
 * A CONTA MASTER é um admin que nenhum outro rebaixa, desliga ou troca a senha; só ela passa o posto adiante. Toda
 * mudança trava a linha da farm antes de olhar quem é a master: passar o posto e rebaixar ao mesmo tempo não se cruzam.
 */

import { z } from 'zod';

import { closeAccess, EmailInput, PersonNameInput } from '@/lib/auth/local';
import { countForgot } from '@/lib/auth/limits';
import { createLink, EMAILED_RESET_MS } from '@/lib/auth/links';
import { loginMode, requirePasswordLogin } from '@/lib/auth/mode';
import { roleLabel } from '@/lib/auth/roles';
import { parseInput, runInTx } from '@/lib/command';
import { actorUserId, type Ctx } from '@/lib/ctx';
import type { Role } from '@/lib/db/types';
import { ConflictError, ForbiddenError, NotFoundError } from '@/lib/errors';
import { farmOf } from '@/lib/farm';

import { canSendMail, sendLink } from './mail';

/** Este ator cuida das pessoas? */
export function canManagePeople(ctx: Ctx): boolean {
  return loginMode() === 'password' && (ctx.user.kind === 'system' || (ctx.user.kind === 'user' && ctx.user.role === 'ADMIN'));
}

function requirePeopleAdmin(ctx: Ctx): void {
  requirePasswordLogin();
  if (!canManagePeople(ctx)) throw new ForbiddenError('Only an admin can manage people.', { hint: 'Ask a Rende admin.' });
}

/** Os papéis que se pode dar: o locador só existe com a locação ligada. */
export function rolesToGive(): readonly Role[] {
  return farmOf().rentals ? ['ARTIST', 'ADMIN', 'LESSOR'] : ['ARTIST', 'ADMIN'];
}

const RoleInput = z.enum(['ADMIN', 'ARTIST', 'LESSOR']).refine((role) => rolesToGive().includes(role), 'This farm does not have this role.');

// ─────────────────────────────── A lista ───────────────────────────────

export interface PersonRow {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: Role;
  readonly roleLabel: string;
  readonly master: boolean;
  readonly you: boolean;
  readonly off: boolean;
  readonly lastSeen: Date | null;
  /** Este admin pode mexer nela? Ninguém mexe na master nem em si mesmo. */
  readonly editable: boolean;
}

export interface InviteRow {
  readonly id: string;
  readonly email: string;
  readonly name: string | null;
  readonly role: Role;
  readonly roleLabel: string;
  readonly expired: boolean;
  readonly expiresAt: Date;
}

export interface PeopleView {
  readonly people: readonly PersonRow[];
  readonly invites: readonly InviteRow[];
  readonly roles: readonly { readonly value: Role; readonly label: string }[];
  readonly youAreMaster: boolean;
  readonly mail: boolean;
}

/** A tela inteira, ou `null`: não é admin, ou este Rende não tem login próprio. */
export async function peopleView(ctx: Ctx): Promise<PeopleView | null> {
  if (!canManagePeople(ctx)) return null;
  const me = actorUserId(ctx.user);
  const [users, links, farm] = await Promise.all([
    ctx.db.user.findMany({ orderBy: [{ createdAt: 'asc' }], select: { id: true, name: true, email: true, role: true, disabledAt: true, sessoesConta: { orderBy: { ultimoUso: 'desc' }, take: 1, select: { ultimoUso: true } } } }),
    ctx.db.accessLink.findMany({ where: { kind: 'INVITE', usedAt: null }, orderBy: { createdAt: 'desc' }, select: { id: true, email: true, name: true, role: true, expiresAt: true } }),
    ctx.db.farmSettings.findUnique({ where: { id: 'farm' }, select: { masterId: true } }),
  ]);
  const master = farm?.masterId ?? null;
  return {
    people: users.map((user) => ({
      id: user.id,
      name: user.name ?? user.email,
      email: user.email,
      role: user.role,
      roleLabel: roleLabel(user.role),
      master: user.id === master,
      you: user.id === me,
      off: user.disabledAt !== null,
      lastSeen: user.sessoesConta[0]?.ultimoUso ?? null,
      editable: user.id !== master && user.id !== me,
    })),
    invites: links.map((link) => ({ id: link.id, email: link.email ?? '', name: link.name, role: link.role ?? 'ARTIST', roleLabel: roleLabel(link.role ?? 'ARTIST'), expired: link.expiresAt <= ctx.now, expiresAt: link.expiresAt })),
    roles: rolesToGive().map((value) => ({ value, label: roleLabel(value) })),
    youAreMaster: me !== null && me === master,
    mail: canSendMail(),
  };
}

// ─────────────────────────────── Os links ───────────────────────────────

export interface GivenLink {
  readonly url: string;
  readonly emailed: boolean;
}

const InviteInput = z.object({ email: EmailInput, role: RoleInput, name: PersonNameInput.nullish() });

/** Convida. Um convite novo para o mesmo email substitui o de antes. */
export async function invitePerson(ctx: Ctx, input: unknown): Promise<GivenLink> {
  requirePeopleAdmin(ctx);
  const { email, role, name } = parseInput(InviteInput, input);
  const link = await runInTx(ctx, async (tx) => {
    if ((await tx.db.user.findUnique({ where: { email }, select: { id: true } })) !== null) {
      throw new ConflictError('EMAIL_TAKEN', `${email} already has an account here.`, { hint: 'Find it in the list.' });
    }
    await tx.db.accessLink.deleteMany({ where: { kind: 'INVITE', email, usedAt: null } });
    return createLink(tx, { kind: 'INVITE', email, role, name: name ?? null });
  });
  return { url: link.url, emailed: await sendLink('invite', email, link.url) };
}

export async function cancelInvite(ctx: Ctx, id: string): Promise<{ readonly id: string }> {
  requirePeopleAdmin(ctx);
  const { count } = await ctx.db.accessLink.deleteMany({ where: { id, kind: 'INVITE', usedAt: null } });
  if (count === 0) throw new NotFoundError('Invite');
  return { id };
}

/** Uma senha nova para alguém: o link aparece para o admin, que entrega. A pessoa continua com a de agora até usá-lo. */
export async function givePasswordLink(ctx: Ctx, id: string): Promise<GivenLink> {
  requirePeopleAdmin(ctx);
  const link = await runInTx(ctx, async (tx) => {
    const target = await lockedTarget(tx, id);
    if (target.disabledAt !== null) throw new ConflictError('PERSON_IS_OFF', `${target.email} is turned off.`, { hint: 'Turn the account on first.' });
    await tx.db.accessLink.deleteMany({ where: { kind: 'RESET', userId: id, usedAt: null } });
    return createLink(tx, { kind: 'RESET', userId: id });
  });
  return { url: link.url, emailed: false };
}

const ForgotInput = z.object({ email: EmailInput });

/**
 * "Forgot your password?": a resposta é a mesma para email que existe e que não existe, e não espera o envio: a demora
 * contaria a diferença.
 */
export function forgotPassword(ctx: Ctx, input: unknown, address: string): { readonly ok: true } {
  requirePasswordLogin();
  const { email } = parseInput(ForgotInput, input);
  countForgot(email, address, ctx.now);
  void emailNewPassword(ctx, email).catch((error: unknown) => console.error('[auth] could not make the password link', error));
  return { ok: true };
}

/** O que o "Forgot" faz por trás. Exportado para o teste esperar por ele. */
export async function emailNewPassword(ctx: Ctx, email: string): Promise<boolean> {
  if (!canSendMail()) return false;
  const user = await ctx.db.user.findUnique({ where: { email }, select: { id: true, disabledAt: true } });
  if (user === null || user.disabledAt !== null) return false;
  const link = await createLink(ctx, { kind: 'RESET', userId: user.id, validMs: EMAILED_RESET_MS });
  return sendLink('reset', email, link.url);
}

// ─────────────────────────────── Mudar uma pessoa ───────────────────────────────

/** Trava a linha da farm e diz quem é a master. */
async function lockMaster(tx: Ctx): Promise<string | null> {
  const rows = await tx.db.$queryRaw<Array<{ masterId: string | null }>>`SELECT "masterId" FROM "FarmSettings" WHERE "id" = 'farm' FOR UPDATE`;
  return rows[0]?.masterId ?? null;
}

/** A pessoa que um admin quer mudar: nunca a master, nunca ele mesmo. O sistema (o comando no servidor) pode tudo. */
async function lockedTarget(tx: Ctx, id: string) {
  const master = await lockMaster(tx);
  const target = await tx.db.user.findUnique({ where: { id }, select: { id: true, email: true, role: true, disabledAt: true } });
  if (target === null) throw new NotFoundError('Person');
  if (tx.user.kind === 'system') return target;
  if (id === master) throw new ForbiddenError('Nobody can change the master account.', { hint: 'Only its owner can hand it over.' });
  if (id === actorUserId(tx.user)) throw new ForbiddenError('You cannot change your own access.', { hint: 'Ask another admin.' });
  return target;
}

const ChangePersonInput = z.object({ role: RoleInput.optional(), off: z.boolean().optional() });

/** O papel e o liga/desliga. Desligar derruba as sessões e os tokens na hora; os jobs da pessoa ficam. */
export async function changePerson(ctx: Ctx, id: string, input: unknown): Promise<{ readonly id: string; readonly role: Role; readonly off: boolean }> {
  requirePeopleAdmin(ctx);
  const { role, off } = parseInput(ChangePersonInput, input);
  return runInTx(ctx, async (tx) => {
    const target = await lockedTarget(tx, id);
    const disabledAt = off === undefined ? target.disabledAt : off ? (target.disabledAt ?? tx.now) : null;
    const saved = await tx.db.user.update({ where: { id }, data: { role: role ?? target.role, disabledAt }, select: { id: true, role: true, disabledAt: true } });
    if (off === true) await closeAccess(tx, id);
    // Quem deixa de ser admin não leva no bolso um convite ou uma senha nova que ele mesmo criou.
    if (saved.disabledAt !== null || saved.role !== 'ADMIN') await tx.db.accessLink.deleteMany({ where: { createdById: id, usedAt: null } });
    return { id: saved.id, role: saved.role, off: saved.disabledAt !== null };
  });
}

/** Passa a conta master. Só a própria master; numa farm sem nenhuma (a que largou a Conta), qualquer admin. */
export async function handOverMaster(ctx: Ctx, id: string): Promise<{ readonly id: string }> {
  requirePeopleAdmin(ctx);
  return runInTx(ctx, async (tx) => {
    const master = await lockMaster(tx);
    if (tx.user.kind !== 'system' && master !== null && master !== actorUserId(tx.user)) throw new ForbiddenError('Only the master account can hand itself over.');
    const target = await tx.db.user.findUnique({ where: { id }, select: { id: true, email: true, disabledAt: true } });
    if (target === null) throw new NotFoundError('Person');
    if (target.disabledAt !== null) throw new ConflictError('PERSON_IS_OFF', `${target.email} is turned off.`, { hint: 'Turn the account on first.' });
    await tx.db.user.update({ where: { id }, data: { role: 'ADMIN' } });
    await tx.db.farmSettings.upsert({ where: { id: 'farm' }, create: { masterId: id }, update: { masterId: id } });
    return { id };
  });
}

// ─────────────────────────────── O comando no servidor ───────────────────────────────

/** `worker/cli/access-link.ts`: sem ninguém na farm, o link do Setup; com `email`, uma senha nova para a pessoa. */
export async function serverLink(ctx: Ctx, email: string | null): Promise<{ readonly kind: 'setup' | 'reset'; readonly url: string }> {
  requirePasswordLogin();
  if (email === null) {
    if ((await ctx.db.user.findFirst({ select: { id: true } })) !== null) throw new ConflictError('ALREADY_SET_UP', 'This Rende already has people.', { hint: 'For a new password, pass --email.' });
    await ctx.db.accessLink.deleteMany({ where: { kind: 'SETUP' } });
    return { kind: 'setup', url: (await createLink(ctx, { kind: 'SETUP' })).url };
  }
  const user = await ctx.db.user.findUnique({ where: { email: parseInput(EmailInput, email) }, select: { id: true } });
  if (user === null) throw new NotFoundError('Person', email);
  return { kind: 'reset', url: (await givePasswordLink(ctx, user.id)).url };
}
