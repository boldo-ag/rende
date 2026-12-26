/** Onde ficam "Renderers" e "People" no Rende com login próprio: no menu principal, só para o admin. */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { accountLinks, sectionLinks } from '@/lib/auth/account-links';
import type { Ctx } from '@/lib/ctx';

const CONTA = ['CONTA_ISSUER', 'CONTA_CLIENT_ID', 'CONTA_CLIENT_SECRET', 'CONTA_CHAVE_INTERNA', 'CONTA_SEGREDO_WEBHOOK'];
const ctxOf = (role: 'ADMIN' | 'ARTIST'): Ctx => ({ user: { kind: 'user', id: 'u', email: 'u@example.com', role }, now: new Date(0) }) as unknown as Ctx;
const labels = (links: readonly { readonly label: string }[]): string[] => links.map((link) => link.label);

afterEach(() => vi.unstubAllEnvs());

describe('the menus', () => {
  it('with its own login, the admin has Renderers and People in the main menu, and the artist does not', () => {
    for (const name of CONTA) vi.stubEnv(name, '');
    expect(labels(sectionLinks(ctxOf('ADMIN')))).toEqual(['Renderers', 'People']);
    expect(labels(accountLinks(ctxOf('ADMIN')))).toEqual(['Getting started', 'Change password']);
    expect(sectionLinks(ctxOf('ARTIST'))).toEqual([]);
    expect(labels(accountLinks(ctxOf('ARTIST')))).toEqual(['Change password']);
  });
});
