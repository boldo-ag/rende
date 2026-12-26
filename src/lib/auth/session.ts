/**
 * rende-layering-allow: lib-no-framework — a sessão é um cookie opaco, e alguém precisa ler o cookie: este arquivo, e só ele (o mesmo desenho de outro app nosso).
 *
 * A sessão, do jeito que o resto do sistema quer consumi-la.
 *
 * QUEM DIZ QUEM ESTÁ LOGADO: a Conta (`conta.ts`, com o pacote em uma pasta que não vem neste repositório): o
 * cookie opaco `__Host-rende-session` (no Mac, `rende-session-rende`), a sessão no banco
 * (`SessaoConta`) e os papéis que a Conta confirma de 10 em 10 minutos. Sem a Conta
 * (`mode.ts`), o login próprio, de email e senha (`local.ts`), na mesma tabela; no Mac, vale também a sessão do
 * `npm run dev:session` (`./sessions.ts`). O
 * resto do sistema não muda: continua perguntando aqui, pelos mesmos nomes.
 *
 * A EXCEÇÃO DE CAMADA (o pragma acima e os dois `eslint-disable` abaixo): ler o cookie exige
 * `next/headers`, e a sessão é lida por toda tela e toda rota. Passar um leitor de cookie por
 * todas elas seria a mesma exceção repetida em cada uma; aqui ela acontece uma vez, com nome.
 *
 * A PONTE COM O `Ctx`: `toActor()` devolve o `Actor` de `src/lib/ctx.ts`. Quem monta o `Ctx` é
 * `src/lib/request-ctx.ts`, e não este arquivo.
 */

// eslint-disable-next-line no-restricted-imports -- o cookie da sessão (ver o cabeçalho)
import { cookies } from 'next/headers';
// eslint-disable-next-line no-restricted-imports -- uma leitura da sessão por pedido (ver o cabeçalho)
import { cache } from 'react';

import type { SessaoAtiva } from '@/lib/auth/conta-porta';

import type { Actor } from '@/lib/ctx';
import { db } from '@/lib/db/client';
import { UnauthorizedError } from '@/lib/errors';

import { contaDoRende } from './conta';
import { userFromSessao } from './conta-regras';
import { loginMode } from './mode';
import { sessionCookieName } from './session-cookie';
import { readSession, type SessionUser } from './sessions';

export type { SessionUser } from './sessions';

// ─────────────────────────── Leitura da sessão ───────────────────────────

/**
 * A sessão do pacote da Conta (a da tela de consentimento do app desktop, 16/10/2026: o código de login do
 * app nasce DELA), ou `null` — sem a Conta ligada também.
 */
export const getContaSession = cache(async (): Promise<SessaoAtiva | null> => {
  const conta = contaDoRende();
  if (conta === null) return null;
  return conta.sessao((await cookies()).get(conta.nomeDoCookie)?.value);
});

/**
 * A pessoa logada, ou `null`. Uma leitura por pedido (`cache`): o layout e a tela perguntam a
 * mesma coisa, e a cada 10 minutos a pergunta vai até a Conta. Zero exceção no caminho feliz: a
 * maioria dos call sites quer decidir o que mostrar, não abortar.
 */
export const getSessionUser = cache(async (): Promise<SessionUser | null> => {
  const jar = await cookies();
  const conta = contaDoRende();
  if (conta !== null) {
    const sessao = await conta.sessao(jar.get(conta.nomeDoCookie)?.value);
    return sessao === null ? null : userFromSessao(db, sessao);
  }
  // Sem a Conta: o login próprio (etapa 8b). Com ela pela metade, em produção ninguém entra (falha fechada). No Mac, vale
  // também a sessão do `dev:session`.
  const production = process.env.NODE_ENV === 'production';
  if (production && loginMode() !== 'password') return null;
  return readSession(db, jar.get(sessionCookieName(process.env['AUTH_URL']))?.value, new Date(), { localOnly: production });
});

/**
 * A pessoa logada, ou 401. É o que o route handler chama, e o `UnauthorizedError` já carrega
 * status e hint — por isso o handler não precisa de um `if`.
 */
export async function requireSessionUser(): Promise<SessionUser> {
  const user = await getSessionUser();
  if (user === null) throw new UnauthorizedError();
  return user;
}

// ──────────────────────────── Ponte para o Ctx ────────────────────────────

/** `SessionUser` → `Actor`. Pura, para o teste montar um ator sem subir servidor. */
export function toActor(user: SessionUser): Actor {
  return { kind: 'user', id: user.id, email: user.email, role: user.role };
}

/** O `Actor` da request atual, ou `null` quando não há sessão. */
export async function getActor(): Promise<Actor | null> {
  const user = await getSessionUser();
  return user === null ? null : toActor(user);
}

/** O `Actor` da request atual, ou 401. */
export async function requireActor(): Promise<Actor> {
  return toActor(await requireSessionUser());
}
