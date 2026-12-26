/**
 * O LOGIN PRÓPRIO (22/12/2026, etapa 8b de notas internas): entrar com email e senha, o Setup da primeira
 * conta, aceitar um convite, a senha nova e trocar a senha. Só no Rende sem a Conta (`mode.ts`): cada porta começa
 * por `requirePasswordLogin`, e com a Conta ligada nenhuma existe.
 *
 *  · A sessão é a MESMA tabela do login da Conta, com o `contaSub` `local:<id>`. O papel de uma sessão dessas sai do
 *    `User` a cada leitura (`sessions.ts`): rebaixar ou desligar alguém vale na hora.
 *  · Email que não existe, senha errada e pessoa desligada têm a mesma resposta, e demoram o mesmo.
 *  · Senha trocada derruba as outras sessões e os tokens do Claude daquela pessoa (a regra do "sair de tudo" da Conta).
 */

import { z } from 'zod';

import { parseInput, runInTx } from '@/lib/command';
import { requireUser, type Ctx } from '@/lib/ctx';
import type { Role } from '@/lib/db/types';
import { ConflictError, UnauthorizedError, ValidationError } from '@/lib/errors';
import { rememberCompany } from '@/lib/farm';

import { contaRoleOf } from './session-roles';
import { countAttempt } from './limits';
import { deadLink, findLink, spendLink, type LiveLink } from './links';
import { requirePasswordLogin } from './mode';
import { hashPassword, verifyPassword } from './password';
import { PASSWORD_MAX, passwordProblem } from './password-strength';
import { LOCAL_SUB, openSession } from './sessions';

export const EmailInput = z.string().trim().toLowerCase().max(254).pipe(z.email('Type a valid email.'));
export const PersonNameInput = z.string().trim().min(1, 'Type your name.').max(80);
const PasswordInput = z.string().max(PASSWORD_MAX, `Use at most ${PASSWORD_MAX} characters.`);

/** De onde veio o pedido (`requestOrigin` em `local-http.ts`). */
export interface From {
  readonly address: string;
  readonly userAgent: string | null;
}

export interface OpenedSession {
  readonly token: string;
  readonly expiraEm: Date;
}

function requireGoodPassword(password: string, about: readonly (string | null)[]): void {
  const message = passwordProblem(
    password,
    about.filter((text): text is string => text !== null),
  );
  if (message !== null) throw new ValidationError(message, [{ path: 'password', message, code: 'weak' }]);
}

/** Abre a sessão. `statusConferidoEm` em 1970: se um dia a Conta for ligada, ela pergunta por esta sessão na hora e a recusa. */
function open(ctx: Ctx, user: { readonly id: string; readonly role: Role }, from: From): Promise<OpenedSession> {
  return openSession(ctx.db, { userId: user.id, contaSub: `${LOCAL_SUB}${user.id}`, papeis: [contaRoleOf(user.role)], statusConferidoEm: new Date(0), ip: from.address, userAgent: from.userAgent }, ctx.now);
}

async function setPassword(ctx: Ctx, userId: string, hash: string): Promise<void> {
  await ctx.db.passwordCredential.upsert({ where: { userId }, create: { userId, hash }, update: { hash } });
}

/** Fecha tudo de uma pessoa: as sessões, os tokens do Claude e os links de senha nova que ainda valem. */
export async function closeAccess(ctx: Ctx, userId: string): Promise<void> {
  await ctx.db.sessaoConta.deleteMany({ where: { userId } });
  await ctx.db.apiToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: ctx.now } });
  await ctx.db.accessLink.updateMany({ where: { userId, usedAt: null }, data: { usedAt: ctx.now } });
}

// ─────────────────────────────── Entrar ───────────────────────────────

const SignInInput = z.object({ email: z.string().trim().toLowerCase().min(1).max(254), password: PasswordInput.min(1) });

export async function signIn(ctx: Ctx, input: unknown, from: From): Promise<OpenedSession> {
  requirePasswordLogin();
  const { email, password } = parseInput(SignInInput, input);
  countAttempt(email, from.address, ctx.now);
  const user = await ctx.db.user.findUnique({ where: { email }, select: { id: true, role: true, disabledAt: true, password: { select: { hash: true } } } });
  const right = await verifyPassword(password, user?.password?.hash ?? null);
  if (user === null || !right || user.disabledAt !== null) throw new UnauthorizedError('Wrong email or password.', { hint: undefined });
  return open(ctx, user, from);
}

// ─────────────────────────────── O Setup da primeira vez ───────────────────────────────

/** Ninguém ainda entrou neste Rende: a porta leva ao Setup. */
export async function needsSetup(ctx: Ctx): Promise<boolean> {
  return (await ctx.db.user.findFirst({ select: { id: true } })) === null;
}

/** O código da tela de Setup ainda vale? */
export async function setupCodeWorks(ctx: Ctx, code: string): Promise<boolean> {
  return (await findLink(ctx, code))?.kind === 'SETUP';
}

const SetupInput = z.object({ code: z.string().max(200), company: z.string().trim().max(60), name: PersonNameInput, email: EmailInput, password: PasswordInput });

/** Cria a conta master e a farm. Só com o código, e só enquanto não existe ninguém: de dois ao mesmo tempo, o primeiro vale. */
export async function setUpFarm(ctx: Ctx, input: unknown, from: From): Promise<OpenedSession> {
  requirePasswordLogin();
  const data = parseInput(SetupInput, input);
  const link = await findLink(ctx, data.code);
  if (link?.kind !== 'SETUP') throw deadLink();
  requireGoodPassword(data.password, [data.email, data.name, data.company]);
  const hash = await hashPassword(data.password);
  const company = data.company === '' ? null : data.company;
  const session = await runInTx(ctx, async (tx) => {
    await spendLink(tx, link.id);
    if (!(await needsSetup(tx))) throw new ConflictError('ALREADY_SET_UP', 'This Rende already has its first account.', { hint: 'Sign in instead.' });
    const master = await tx.db.user.create({ data: { email: data.email, name: data.name, role: 'ADMIN' }, select: { id: true, role: true } });
    await setPassword(tx, master.id, hash);
    // A linha é uma só (`farm`): um segundo Setup ao mesmo tempo bate nela e volta.
    await tx.db.farmSettings.create({ data: { company, masterId: master.id } });
    return open(tx, master, from);
  });
  rememberCompany(company);
  return session;
}

// ─────────────────────────────── O convite e a senha nova ───────────────────────────────

const AcceptInput = z.object({ token: z.string().max(200), name: PersonNameInput.optional(), password: PasswordInput });

async function personOf(tx: Ctx, link: LiveLink, name: string | undefined): Promise<{ readonly id: string; readonly role: Role }> {
  if (link.kind === 'RESET' && link.user !== null) {
    await closeAccess(tx, link.user.id);
    return link.user;
  }
  if (link.kind !== 'INVITE' || link.email === null || link.role === null) throw deadLink();
  const taken = await tx.db.user.findUnique({ where: { email: link.email }, select: { id: true } });
  if (taken !== null) throw new ConflictError('EMAIL_TAKEN', 'This email already has an account here.', { hint: 'Sign in instead.' });
  return tx.db.user.create({ data: { email: link.email, name: name ?? link.name, role: link.role }, select: { id: true, role: true } });
}

/** A página `/link/<código>`: a pessoa escolhe a senha e já entra. Serve o convite e a senha nova. */
export async function acceptLink(ctx: Ctx, input: unknown, from: From): Promise<OpenedSession> {
  requirePasswordLogin();
  const data = parseInput(AcceptInput, input);
  const link = await findLink(ctx, data.token);
  if (link === null || link.kind === 'SETUP') throw deadLink();
  requireGoodPassword(data.password, [link.email, link.user?.email ?? null, link.user?.name ?? null, data.name ?? null]);
  const hash = await hashPassword(data.password);
  return runInTx(ctx, async (tx) => {
    await spendLink(tx, link.id);
    const person = await personOf(tx, link, data.name);
    await setPassword(tx, person.id, hash);
    return open(tx, person, from);
  });
}

/** O que a página do link mostra, ou `null`: o link não vale. */
export async function linkView(ctx: Ctx, token: string): Promise<{ readonly invite: boolean; readonly email: string; readonly name: string } | null> {
  const link = await findLink(ctx, token);
  if (link?.kind === 'INVITE' && link.email !== null) return { invite: true, email: link.email, name: link.name ?? '' };
  if (link?.kind === 'RESET' && link.user !== null) return { invite: false, email: link.user.email, name: link.user.name ?? '' };
  return null;
}

// ─────────────────────────────── Trocar a senha ───────────────────────────────

const ChangeInput = z.object({ current: PasswordInput, password: PasswordInput });

/** "Change password": pede a de agora, derruba as outras sessões e devolve uma nova para este navegador. */
export async function changePassword(ctx: Ctx, input: unknown, from: From): Promise<OpenedSession> {
  requirePasswordLogin();
  const actor = requireUser(ctx);
  const data = parseInput(ChangeInput, input);
  countAttempt(actor.email, from.address, ctx.now);
  const user = await ctx.db.user.findUniqueOrThrow({ where: { id: actor.id }, select: { id: true, email: true, name: true, role: true, password: { select: { hash: true } } } });
  if (!(await verifyPassword(data.current, user.password?.hash ?? null))) {
    const message = 'This is not your current password.';
    throw new ValidationError(message, [{ path: 'current', message, code: 'wrong' }]);
  }
  requireGoodPassword(data.password, [user.email, user.name]);
  const hash = await hashPassword(data.password);
  return runInTx(ctx, async (tx) => {
    await setPassword(tx, user.id, hash);
    await closeAccess(tx, user.id);
    return open(tx, user, from);
  });
}
