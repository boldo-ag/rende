import { describe, expect, it } from 'vitest';

import { sessionCookieName, SESSION_COOKIE_NAMES, SESSION_COOKIE_PLAIN, SESSION_COOKIE_SECURE } from '@/lib/auth/session-cookie';
import { hashSessionToken, judgeSession, newSessionToken, openSession, readSession, SESSION_DAYS, SLIDE_EVERY_MS } from '@/lib/auth/sessions';
import type { Db, Role } from '@/lib/db/types';

const DAY = 86_400_000;
const NOW = new Date('2026-10-12T12:00:00Z');

describe('the session cookie', () => {
  it('is the Conta package cookie: __Host- prefixed under HTTPS, rende-session-rende on http://localhost', () => {
    expect(SESSION_COOKIE_SECURE).toBe('__Host-rende-session');
    expect(SESSION_COOKIE_PLAIN).toBe('rende-session-rende');
    expect(sessionCookieName('https://render.example.com')).toBe(SESSION_COOKIE_SECURE);
    expect(sessionCookieName('HTTPS://RENDER.EXAMPLE.COM')).toBe(SESSION_COOKIE_SECURE);
    expect(sessionCookieName('http://localhost:3005')).toBe(SESSION_COOKIE_PLAIN);
    expect(sessionCookieName(undefined)).toBe(SESSION_COOKIE_PLAIN);
    expect(SESSION_COOKIE_NAMES).toEqual([SESSION_COOKIE_SECURE, SESSION_COOKIE_PLAIN]);
  });

  it('is opaque: 32 random bytes in base64url, never the same twice', () => {
    const a = newSessionToken();
    const b = newSessionToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(a).not.toBe(b);
  });

  it('is stored only as its SHA-256', () => {
    expect(hashSessionToken('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('judgeSession', () => {
  it('expires at the stored date, not after it', () => {
    expect(judgeSession({ expiraEm: NOW, ultimoUso: NOW }, NOW)).toEqual({ kind: 'expired' });
    expect(judgeSession({ expiraEm: new Date(NOW.getTime() - 1), ultimoUso: NOW }, NOW)).toEqual({ kind: 'expired' });
  });

  it('does not write within the hour', () => {
    const lastUse = new Date(NOW.getTime() - SLIDE_EVERY_MS);
    expect(judgeSession({ expiraEm: new Date(NOW.getTime() + DAY), ultimoUso: lastUse }, NOW)).toEqual({ kind: 'valid', slide: null });
  });

  it('slides the 30 days once the last use is more than an hour old', () => {
    const lastUse = new Date(NOW.getTime() - SLIDE_EVERY_MS - 1);
    expect(judgeSession({ expiraEm: new Date(NOW.getTime() + DAY), ultimoUso: lastUse }, NOW)).toEqual({
      kind: 'valid',
      slide: { ultimoUso: NOW, expiraEm: new Date(NOW.getTime() + SESSION_DAYS * DAY) },
    });
  });
});

// ───────────── readSession / openSession contra um banco de mentira ─────────────

interface Row {
  id: string;
  expiraEm: Date;
  ultimoUso: Date;
  /** Os papéis como a Conta os diz (`admin`, `artista`): é deles que sai o papel. */
  contaSub: string;
  papeis: string[];
  user: { id: string; email: string; name: string | null; role: Role; disabledAt: Date | null };
}

/** Só o pedaço do Prisma que a sessão usa, guardado num Map. */
function fakeDb(rows: Row[] = []) {
  const table = new Map(rows.map((row) => [row.id, { ...row }]));
  const created: Array<Record<string, unknown>> = [];
  const sessaoConta = {
    findUnique: async ({ where }: { where: { id: string } }) => table.get(where.id) ?? null,
    deleteMany: async ({ where }: { where: { id: string } }) => ({ count: table.delete(where.id) ? 1 : 0 }),
    update: async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
      const row = table.get(where.id);
      if (row === undefined) throw new Error('not found');
      Object.assign(row, data);
      return row;
    },
    create: async ({ data }: { data: Record<string, unknown> }) => {
      created.push(data);
      return data;
    },
  };
  return { db: { sessaoConta } as unknown as Db, table, created };
}

const ADA = { id: 'u1', email: 'ada@example.com', name: 'Ada', role: 'ADMIN' as Role, disabledAt: null };

describe('readSession', () => {
  it('returns nobody without a cookie, or with one the database does not know', async () => {
    const { db } = fakeDb();
    expect(await readSession(db, undefined, NOW)).toBeNull();
    expect(await readSession(db, '', NOW)).toBeNull();
    expect(await readSession(db, 'forged', NOW)).toBeNull();
  });

  it('returns the person behind a valid cookie, looked up by its hash, with the role from the session roles', async () => {
    const token = newSessionToken();
    const { db } = fakeDb([{ id: hashSessionToken(token), contaSub: 'sub-ada', expiraEm: new Date(NOW.getTime() + DAY), ultimoUso: NOW, papeis: ['artista'], user: ADA }]);
    expect(await readSession(db, token, NOW)).toEqual({ id: 'u1', email: 'ada@example.com', name: 'Ada', role: 'ARTIST', photo: null });
    const admin = newSessionToken();
    const other = fakeDb([{ id: hashSessionToken(admin), contaSub: 'sub-ada', expiraEm: new Date(NOW.getTime() + DAY), ultimoUso: NOW, papeis: ['admin'], user: ADA }]);
    expect(await readSession(other.db, admin, NOW)).toMatchObject({ role: 'ADMIN' });
  });

  it('turns away a session with no Rende role (an old one, with the English name)', async () => {
    const token = newSessionToken();
    const { db } = fakeDb([{ id: hashSessionToken(token), contaSub: 'sub-ada', expiraEm: new Date(NOW.getTime() + DAY), ultimoUso: NOW, papeis: ['artist'], user: ADA }]);
    expect(await readSession(db, token, NOW)).toBeNull();
  });

  it('deletes an expired session', async () => {
    const token = newSessionToken();
    const { db, table } = fakeDb([{ id: hashSessionToken(token), contaSub: 'sub-ada', expiraEm: NOW, ultimoUso: NOW, papeis: ['artista'], user: ADA }]);
    expect(await readSession(db, token, NOW)).toBeNull();
    expect(table.size).toBe(0);
  });

  it('turns away a person who was disabled, without touching the session', async () => {
    const token = newSessionToken();
    const id = hashSessionToken(token);
    const lastUse = new Date(NOW.getTime() - 2 * SLIDE_EVERY_MS);
    const { db, table } = fakeDb([{ id, contaSub: 'sub-ada', expiraEm: new Date(NOW.getTime() + DAY), ultimoUso: lastUse, papeis: ['admin'], user: { ...ADA, disabledAt: NOW } }]);
    expect(await readSession(db, token, NOW)).toBeNull();
    expect(table.get(id)?.ultimoUso).toEqual(lastUse);
  });

  it('slides the validity when the last use is old enough', async () => {
    const token = newSessionToken();
    const id = hashSessionToken(token);
    const { db, table } = fakeDb([{ id, contaSub: 'sub-ada', expiraEm: new Date(NOW.getTime() + DAY), ultimoUso: new Date(NOW.getTime() - 2 * SLIDE_EVERY_MS), papeis: ['artista'], user: ADA }]);
    expect(await readSession(db, token, NOW)).not.toBeNull();
    expect(table.get(id)?.expiraEm).toEqual(new Date(NOW.getTime() + SESSION_DAYS * DAY));
    expect(table.get(id)?.ultimoUso).toEqual(NOW);
  });
});

describe('openSession', () => {
  it('stores the hash, never the token, for 30 days', async () => {
    const { db, created } = fakeDb();
    const { token, expiraEm } = await openSession(db, { userId: 'u1', contaSub: 'dev:ada@example.com', papeis: ['artista'] }, NOW);
    expect(expiraEm).toEqual(new Date(NOW.getTime() + SESSION_DAYS * DAY));
    expect(created).toHaveLength(1);
    const row = created[0]!;
    expect(row['id']).toBe(hashSessionToken(token));
    expect(Object.values(row)).not.toContain(token);
    expect(row).toMatchObject({ userId: 'u1', contaSub: 'dev:ada@example.com', tipo: 'web', papeis: ['artista'], statusConferidoEm: NOW, ultimoUso: NOW });
  });
});
