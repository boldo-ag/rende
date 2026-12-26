/**
 * O LOGIN PRÓPRIO no banco de verdade (22/12/2026, etapa 8b de notas internas): o Setup, entrar, o convite, a
 * senha nova, desligar, a conta master e as corridas (dois ao mesmo tempo).
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createApiToken, resolveApiToken } from '@/lib/auth/api-token';
import { resetLoginLimits } from '@/lib/auth/limits';
import { acceptLink, changePassword, linkView, needsSetup, setUpFarm, setupCodeWorks, signIn, type OpenedSession } from '@/lib/auth/local';
import { openSession, readSession } from '@/lib/auth/sessions';
import type { Ctx } from '@/lib/ctx';
import { farmOf, rememberCompany } from '@/lib/farm';
import { memoryMailer } from '@/lib/notify/mailer';
import { firstSteps } from '@/lib/people/first-steps';
import { cancelInvite, changePerson, emailNewPassword, forgotPassword, givePasswordLink, handOverMaster, invitePerson, peopleView, serverLink } from '@/lib/people/people';

import { makeJob, makeMachine, openDb, resetDb, systemCtx, T0, userCtx, type UserActor } from './support';

const outbox = memoryMailer();
let mailOn = false;
vi.mock('@/lib/notify/mailer', async (original) => ({ ...(await original<Record<string, unknown>>()), mailerFromEnv: () => (mailOn ? outbox : null) }));

const db = openDb();
const FROM = { address: '203.0.113.7', userAgent: 'vitest' };
const GOOD = 'blue otter kite moon';
const sys = (now = T0): Ctx => systemCtx(db, now);
const tokenOf = (url: string): string => url.split('/link/')[1] ?? new URL(url).searchParams.get('code') ?? '';
const reader = (session: OpenedSession, now = T0) => readSession(db, session.token, now, { localOnly: true });

async function actorOf(session: OpenedSession): Promise<UserActor> {
  const user = await reader(session);
  if (user === null) throw new Error('no session');
  return { kind: 'user', id: user.id, email: user.email, role: user.role };
}

/** O Setup feito: a master, já com o `Ctx` dela. */
async function farmWithMaster(): Promise<{ readonly master: UserActor; readonly ctx: Ctx; readonly session: OpenedSession }> {
  const code = tokenOf((await serverLink(sys(), null)).url);
  const session = await setUpFarm(sys(), { code, company: 'Acme', name: 'Mia', email: 'Mia@Example.com ', password: GOOD }, FROM);
  const master = await actorOf(session);
  return { master, ctx: userCtx(db, master), session };
}

async function join(ctx: Ctx, email: string, role: 'ADMIN' | 'ARTIST' = 'ARTIST'): Promise<{ readonly actor: UserActor; readonly session: OpenedSession }> {
  const invite = await invitePerson(ctx, { email, role });
  const session = await acceptLink(sys(), { token: tokenOf(invite.url), name: 'New', password: GOOD }, FROM);
  return { actor: await actorOf(session), session };
}

beforeEach(async () => {
  await resetDb(db);
  resetLoginLimits();
  vi.stubEnv('AUTH_URL', 'https://rende.example.test');
  vi.stubEnv('RENDE_COMPANY', '');
  mailOn = false;
  outbox.sent.length = 0;
});
afterEach(() => {
  vi.unstubAllEnvs();
  rememberCompany(null);
});
afterAll(async () => {
  await db.$disconnect();
});

describe('the first time', () => {
  it('the server gives a link, the link makes the master, and then the setup is gone', async () => {
    expect(await needsSetup(sys())).toBe(true);
    const old = await serverLink(sys(), null);
    const link = await serverLink(sys(), null);
    expect(link.url).toMatch(/^https:\/\/rende\.example\.test\/setup\?code=[\w-]{43}$/u);
    expect(await setupCodeWorks(sys(), tokenOf(old.url))).toBe(false);
    expect(await db.accessLink.count({ where: { tokenHash: tokenOf(link.url) } })).toBe(0);

    const input = { code: tokenOf(link.url), company: 'Acme', name: 'Mia', email: 'Mia@Example.com', password: GOOD };
    await expect(setUpFarm(sys(), { ...input, code: 'guess' }, FROM)).rejects.toThrow('not valid');
    await expect(setUpFarm(sys(), { ...input, password: 'miamiamia1' }, FROM)).rejects.toThrow();
    const session = await setUpFarm(sys(), input, FROM);
    expect(await reader(session)).toMatchObject({ email: 'mia@example.com', role: 'ADMIN' });
    expect(farmOf().company).toBe('Acme');
    expect(await needsSetup(sys())).toBe(false);
    await expect(setUpFarm(sys(), input, FROM)).rejects.toThrow('not valid');
    await expect(serverLink(sys(), null)).rejects.toThrow('already has people');
  });

  it('the first steps follow the farm, and only the admin of this login sees them', async () => {
    const { ctx } = await farmWithMaster();
    await db.recipe.updateMany({ data: { access: 'OFF' } });
    const done = async () => (await firstSteps(ctx))?.steps.map((step) => step.done);
    expect(await done()).toEqual([false, false, false, false]);
    expect((await firstSteps(ctx))?.next?.href).toBe('/settings/renderers');

    await db.recipe.update({ where: { id: 'c4d-redshift' }, data: { access: 'EVERYONE' } });
    const machine = await makeMachine(db, 'TOWER-01');
    await db.machine.update({ where: { id: machine.id }, data: { lastSeenAt: null } });
    expect(await done()).toEqual([true, false, false, false]);
    await db.machine.update({ where: { id: machine.id }, data: { lastSeenAt: T0 } });
    const artist = await join(ctx, 'artist@example.com');
    expect(await done()).toEqual([true, true, true, false]);
    expect(await firstSteps(userCtx(db, artist.actor))).toBeNull();

    // Um rascunho ainda não é um job mandado.
    const job = await makeJob(ctx);
    await db.job.update({ where: { id: job.id }, data: { status: 'DRAFT' } });
    expect(await done()).toEqual([true, true, true, false]);
    await db.job.update({ where: { id: job.id }, data: { status: 'QUEUED' } });
    expect(await firstSteps(ctx)).toMatchObject({ done: 4, next: null });
  });

  it('two at the same time: only one becomes the master', async () => {
    const code = tokenOf((await serverLink(sys(), null)).url);
    const make = (email: string) => setUpFarm(sys(), { code, company: '', name: 'Someone', email, password: GOOD }, FROM);
    const done = await Promise.allSettled([make('one@example.com'), make('two@example.com')]);
    expect(done.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(await db.user.count()).toBe(1);
  });

  it('a server that already has people never goes through the setup', async () => {
    const code = tokenOf((await serverLink(sys(), null)).url);
    await db.user.create({ data: { email: 'old@example.com', role: 'ADMIN' } });
    await expect(setUpFarm(sys(), { code, company: '', name: 'Eve', email: 'eve@example.com', password: GOOD }, FROM)).rejects.toThrow('already has its first account');
    expect(await db.user.count()).toBe(1);
  });
});

describe('signing in', () => {
  it('says the same for a wrong password, an unknown email and a person turned off', async () => {
    const { ctx } = await farmWithMaster();
    const { actor } = await join(ctx, 'bo@example.com');
    expect(await reader(await signIn(sys(), { email: ' BO@example.com', password: GOOD }, FROM))).toMatchObject({ id: actor.id, role: 'ARTIST' });
    await changePerson(ctx, actor.id, { off: true });
    for (const input of [{ email: 'mia@example.com', password: 'wrong' }, { email: 'nobody@example.com', password: GOOD }, { email: 'bo@example.com', password: GOOD }]) {
      await expect(signIn(sys(), input, FROM)).rejects.toThrow('Wrong email or password.');
    }
  });

  it('stops guessing after 10 tries from one address, and not the person at another one', async () => {
    await farmWithMaster();
    for (let i = 0; i < 10; i += 1) await expect(signIn(sys(), { email: 'mia@example.com', password: `guess ${i}` }, FROM)).rejects.toThrow('Wrong');
    await expect(signIn(sys(), { email: 'mia@example.com', password: GOOD }, FROM)).rejects.toThrow('Too many attempts');
    expect(await signIn(sys(), { email: 'mia@example.com', password: GOOD }, { ...FROM, address: '198.51.100.1' })).toBeTruthy();
  });

  it('in production, only its own sessions count: one from the Conta has nobody to check it', async () => {
    const { master } = await farmWithMaster();
    const conta = await openSession(db, { userId: master.id, contaSub: 'sub-mia', papeis: ['admin'] }, T0);
    expect(await reader(conta)).toBeNull();
    expect(await readSession(db, conta.token, T0)).not.toBeNull();
  });
});

describe('invites and new passwords', () => {
  it('an invite works once, and a new one replaces the old one', async () => {
    const { ctx } = await farmWithMaster();
    const old = await invitePerson(ctx, { email: 'bo@example.com', role: 'ARTIST' });
    const fresh = await invitePerson(ctx, { email: 'bo@example.com', role: 'ADMIN', name: 'Bo' });
    expect(fresh.emailed).toBe(false);
    expect(await linkView(sys(), tokenOf(old.url))).toBeNull();
    expect(await linkView(sys(), tokenOf(fresh.url))).toEqual({ invite: true, email: 'bo@example.com', name: 'Bo' });
    const accept = () => acceptLink(sys(), { token: tokenOf(fresh.url), password: GOOD }, FROM);
    const done = await Promise.allSettled([accept(), accept()]);
    expect(done.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    await expect(invitePerson(ctx, { email: 'bo@example.com', role: 'ARTIST' })).rejects.toThrow('already has an account');
  });

  it('expires after 7 days, and can be canceled', async () => {
    const { ctx } = await farmWithMaster();
    const invite = await invitePerson(ctx, { email: 'bo@example.com', role: 'ARTIST' });
    expect(await linkView(sys(new Date(T0.getTime() + 7 * 86_400_000)), tokenOf(invite.url))).toBeNull();
    const [row] = (await peopleView(ctx))?.invites ?? [];
    await cancelInvite(ctx, row?.id ?? '');
    await expect(acceptLink(sys(), { token: tokenOf(invite.url), name: 'Bo', password: GOOD }, FROM)).rejects.toThrow('not valid');
  });

  it('a setup code is not an invite, and an invite is not a setup code', async () => {
    const setup = tokenOf((await serverLink(sys(), null)).url);
    await expect(acceptLink(sys(), { token: setup, name: 'Eve', password: GOOD }, FROM)).rejects.toThrow('not valid');
    const { ctx } = await farmWithMaster();
    expect(await setupCodeWorks(sys(), tokenOf((await invitePerson(ctx, { email: 'bo@example.com', role: 'ARTIST' })).url))).toBe(false);
  });

  it('a new password signs everything else out: the sessions and the Claude tokens', async () => {
    const { ctx } = await farmWithMaster();
    const { actor, session } = await join(ctx, 'bo@example.com');
    const claude = await createApiToken(userCtx(db, actor), { name: 'Mac' });
    const link = await givePasswordLink(ctx, actor.id);
    expect(await reader(session)).not.toBeNull();
    const next = await acceptLink(sys(), { token: tokenOf(link.url), password: 'green river stone lamp' }, FROM);
    expect(await reader(session)).toBeNull();
    expect(await reader(next)).not.toBeNull();
    expect((await resolveApiToken(db, claude.token)).ok).toBe(false);
    await expect(signIn(sys(), { email: 'bo@example.com', password: GOOD }, FROM)).rejects.toThrow('Wrong');
  });

  it('changing it needs the current one', async () => {
    const { ctx, session } = await farmWithMaster();
    await expect(changePassword(ctx, { current: 'nope', password: 'green river stone lamp' }, FROM)).rejects.toThrow('not your current password');
    const next = await changePassword(ctx, { current: GOOD, password: 'green river stone lamp' }, FROM);
    expect([await reader(session), (await reader(next))?.email]).toEqual([null, 'mia@example.com']);
  });

  it('"Forgot" answers the same for everyone, and stops after 3 an hour', async () => {
    await farmWithMaster();
    expect(forgotPassword(sys(), { email: 'mia@example.com' }, 'a')).toEqual({ ok: true });
    expect(forgotPassword(sys(), { email: 'nobody@example.com' }, 'a')).toEqual({ ok: true });
    forgotPassword(sys(), { email: 'mia@example.com' }, 'b');
    forgotPassword(sys(), { email: 'mia@example.com' }, 'c');
    expect(() => forgotPassword(sys(), { email: 'mia@example.com' }, 'd')).toThrow('Too many attempts');
    // Sem email configurado, nenhum link nasce à toa.
    expect(await emailNewPassword(sys(), 'mia@example.com')).toBe(false);
    expect(await db.accessLink.count({ where: { kind: 'RESET' } })).toBe(0);
  });
});

describe('with email set up', () => {
  it('the invite and the new password go by email, and the password link lives 1 hour', async () => {
    const { ctx } = await farmWithMaster();
    mailOn = true;
    const invite = await invitePerson(ctx, { email: 'bo@example.com', role: 'ARTIST' });
    expect(invite.emailed).toBe(true);
    expect(outbox.sent[0]).toMatchObject({ to: ['bo@example.com'], subject: 'You are invited to Rende' });
    expect(outbox.sent[0]?.text).toContain(invite.url);
    expect(outbox.sent[0]?.text).toContain('the Acme render farm');

    expect(await emailNewPassword(sys(), 'nobody@example.com')).toBe(false);
    expect(await emailNewPassword(sys(), 'mia@example.com')).toBe(true);
    const url = /https:\S+/u.exec(outbox.sent[1]?.text ?? '')?.[0] ?? '';
    expect(await linkView(sys(new Date(T0.getTime() + 59 * 60_000)), tokenOf(url))).toMatchObject({ email: 'mia@example.com' });
    expect(await linkView(sys(new Date(T0.getTime() + 60 * 60_000)), tokenOf(url))).toBeNull();
  });
});

describe('people and the master account', () => {
  it('a role and a switch count at once, in the same session', async () => {
    const { ctx } = await farmWithMaster();
    const { actor, session } = await join(ctx, 'bo@example.com', 'ADMIN');
    expect((await reader(session))?.role).toBe('ADMIN');
    await changePerson(ctx, actor.id, { role: 'ARTIST' });
    expect((await reader(session))?.role).toBe('ARTIST');
    await changePerson(ctx, actor.id, { off: true });
    expect(await reader(session)).toBeNull();
    await changePerson(ctx, actor.id, { off: false });
    expect(await signIn(sys(), { email: 'bo@example.com', password: GOOD }, FROM)).toBeTruthy();
  });

  it('nobody touches the master, nobody changes themselves, and an artist changes nobody', async () => {
    const { ctx, master } = await farmWithMaster();
    const admin = (await join(ctx, 'bo@example.com', 'ADMIN')).actor;
    const artist = (await join(ctx, 'cy@example.com')).actor;
    const asAdmin = userCtx(db, admin);
    for (const attack of [() => changePerson(asAdmin, master.id, { role: 'ARTIST' }), () => changePerson(asAdmin, master.id, { off: true }), () => givePasswordLink(asAdmin, master.id)]) {
      await expect(attack()).rejects.toThrow('Nobody can change the master');
    }
    await expect(handOverMaster(asAdmin, admin.id)).rejects.toThrow('Only the master');
    await expect(changePerson(asAdmin, admin.id, { off: true })).rejects.toThrow('your own access');
    await expect(changePerson(ctx, master.id, { off: true })).rejects.toThrow('master');
    const asArtist = userCtx(db, artist);
    await expect(invitePerson(asArtist, { email: 'x@example.com', role: 'ADMIN' })).rejects.toThrow('Only an admin');
    await expect(changePerson(asArtist, admin.id, { off: true })).rejects.toThrow('Only an admin');
    expect(await peopleView(asArtist)).toBeNull();
  });

  it('an admin who leaves takes no invite and no password link along', async () => {
    const { ctx } = await farmWithMaster();
    const admin = (await join(ctx, 'bo@example.com', 'ADMIN')).actor;
    const artist = (await join(ctx, 'cy@example.com')).actor;
    const invite = await invitePerson(userCtx(db, admin), { email: 'back@example.com', role: 'ADMIN' });
    const link = await givePasswordLink(userCtx(db, admin), artist.id);
    await changePerson(ctx, admin.id, { off: true });
    expect([await linkView(sys(), tokenOf(invite.url)), await linkView(sys(), tokenOf(link.url))]).toEqual([null, null]);
  });

  it('the master hands over, and the server can always make a new password', async () => {
    const { ctx, master } = await farmWithMaster();
    const next = (await join(ctx, 'bo@example.com')).actor;
    await handOverMaster(ctx, next.id);
    const view = await peopleView(userCtx(db, { ...next, role: 'ADMIN' }));
    expect(view?.people.map((person) => [person.email, person.role, person.master])).toEqual([
      ['mia@example.com', 'ADMIN', false],
      ['bo@example.com', 'ADMIN', true],
    ]);
    await expect(handOverMaster(ctx, master.id)).rejects.toThrow('Only the master');
    const rescue = await serverLink(sys(), 'bo@example.com');
    expect(await linkView(sys(), tokenOf(rescue.url))).toMatchObject({ invite: false, email: 'bo@example.com' });
  });

  it('the lessor role exists only with rentals on', async () => {
    const { ctx } = await farmWithMaster();
    vi.stubEnv('RENDE_RENTALS', '');
    await expect(invitePerson(ctx, { email: 'x@example.com', role: 'LESSOR' })).rejects.toThrow();
    vi.stubEnv('RENDE_RENTALS', 'on');
    expect((await invitePerson(ctx, { email: 'x@example.com', role: 'LESSOR' })).url).toContain('/link/');
  });
});
