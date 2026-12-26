/**
 * A SESSÃO SEM A CONTA — o mecanismo do pacote da Conta, para quando ela não está ligada.
 *
 * Com as cinco variáveis `CONTA_*`, quem lê e abre a sessão é o pacote (uma pasta que não vem neste repositório,
 * por `conta.ts`). Sem elas (o Mac antes de cadastrar, ou sem a Conta local), a única sessão que
 * existe é a do `npm run dev:session`, e é este arquivo que a abre e a lê — na MESMA tabela
 * (`SessaoConta`), com o MESMO cookie e as mesmas contas do pacote:
 *   - o cookie é OPACO: 32 bytes aleatórios, em base64url, e nada mais;
 *   - o banco guarda só o SHA-256 dele (o id da `SessaoConta`): quem lê o banco não entra;
 *   - a validade é de 30 dias e DESLIZA a cada uso, com no máximo uma escrita por hora — ler a
 *     sessão não pode virar uma escrita por request;
 *   - o papel vem dos papéis da sessão (`admin`, `artista`, como a Conta os diz), e pessoa
 *     desligada (`disabledAt`) não entra — a mesma regra do caminho da Conta (`sessionUserOf`).
 *
 * Desde a etapa 8b, é também o leitor do login próprio (email e senha, `local.ts`), aí em produção.
 *
 * O que só o pacote faz: a conferência do status de 10 em 10 minutos e as rotas de entrar e sair.
 *
 * Domínio puro: recebe o `db`, não importa o cliente global nem o Next. É o que deixa o
 * `scripts/dev-session.ts` abrir uma sessão pelo mesmo caminho, e o teste conferir as contas sem
 * banco.
 */

import { createHash, randomBytes } from 'node:crypto';

import type { Db, Role } from '@/lib/db/types';

import { contaRoleOf, sessionUserOf } from './session-roles';

/** Quantos dias a sessão vale depois do último uso. */
export const SESSION_DAYS = 30;

const DAY_MS = 86_400_000;

/** O começo do `contaSub` de uma sessão do login próprio (`local.ts`, etapa 8b): não há Conta por trás. */
export const LOCAL_SUB = 'local:';

/** O deslize da validade acontece no máximo uma vez por hora. */
export const SLIDE_EVERY_MS = 3_600_000;

/** A pessoa logada, do jeito que o resto do sistema quer consumir. */
export interface SessionUser {
  readonly id: string;
  readonly email: string;
  readonly name: string | null;
  readonly role: Role;
  /** A foto da Conta (21/10/2026), ou `null`/ausente: as iniciais. */
  readonly photo?: string | null;
}

/** O valor do cookie: 32 bytes aleatórios. Só existe no navegador e no momento em que nasce. */
export function newSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

/** O id da sessão no banco: o SHA-256 (hex) do valor do cookie. */
export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** As duas datas que decidem se a sessão vale. */
export interface SessionTimes {
  readonly expiraEm: Date;
  readonly ultimoUso: Date;
}

export type SessionVerdict =
  | { readonly kind: 'expired' }
  /** `slide` é o que gravar para deslizar a validade, ou `null` quando ainda não é hora. */
  | { readonly kind: 'valid'; readonly slide: { readonly ultimoUso: Date; readonly expiraEm: Date } | null };

/** Pura: o que fazer com a sessão guardada, neste instante. */
export function judgeSession(session: SessionTimes, now: Date): SessionVerdict {
  const at = now.getTime();
  if (session.expiraEm.getTime() <= at) return { kind: 'expired' };
  if (at - session.ultimoUso.getTime() <= SLIDE_EVERY_MS) return { kind: 'valid', slide: null };
  return { kind: 'valid', slide: { ultimoUso: now, expiraEm: new Date(at + SESSION_DAYS * DAY_MS) } };
}

/**
 * A pessoa do valor do cookie, ou `null`. Sessão vencida é apagada; sessão no prazo desliza.
 * A do login próprio (`local:`) tem o papel do `User` de agora; `localOnly` recusa as outras (em produção sem a Conta,
 * uma sessão antiga da Conta não tem mais quem a confira). Nunca lança por cookie ruim: quem chama quer decidir o que mostrar, não abortar.
 */
export async function readSession(db: Db, token: string | null | undefined, now: Date, options: { readonly localOnly?: boolean } = {}): Promise<SessionUser | null> {
  if (token === null || token === undefined || token === '') return null;
  const id = hashSessionToken(token);
  const row = await db.sessaoConta.findUnique({
    where: { id },
    select: { expiraEm: true, ultimoUso: true, papeis: true, contaSub: true, user: { select: { id: true, email: true, name: true, role: true, disabledAt: true } } },
  });
  if (row === null) return null;
  const local = row.contaSub.startsWith(LOCAL_SUB);
  if (options.localOnly === true && !local) return null;

  const verdict = judgeSession(row, now);
  if (verdict.kind === 'expired') {
    await db.sessaoConta.deleteMany({ where: { id } });
    return null;
  }
  const user = sessionUserOf(row.user, local ? [contaRoleOf(row.user.role)] : row.papeis);
  if (user === null) return null;
  if (verdict.slide !== null) {
    // Sessão que sumiu no meio (apagada em outra aba): nada a fazer.
    await db.sessaoConta.update({ where: { id }, data: verdict.slide }).catch(() => undefined);
  }
  return user;
}

/** O que uma sessão nova precisa saber. */
export interface NewSession {
  readonly userId: string;
  /** O `sub` da Conta. A sessão de desenvolvimento usa `dev:<email>`. */
  readonly contaSub: string;
  /** Os papéis como a Conta os diz (`admin`, `artista`: `contaRoleOf` em `conta-regras.ts`). */
  readonly papeis: readonly string[];
  /** Padrão: agora. A sessão de desenvolvimento passa 2100, para o pacote da Conta (quando ligado) não perguntar por ela. */
  readonly statusConferidoEm?: Date;
  readonly ip?: string | null;
  readonly userAgent?: string | null;
}

/**
 * Abre uma sessão e devolve o valor do cookie — a única vez que ele existe fora do navegador — e
 * a validade. Quem chama decide o que fazer com ele (o login põe no cookie; o `dev:session`
 * imprime no terminal).
 */
export async function openSession(db: Db, data: NewSession, now: Date): Promise<{ readonly token: string; readonly expiraEm: Date }> {
  const token = newSessionToken();
  const expiraEm = new Date(now.getTime() + SESSION_DAYS * DAY_MS);
  await db.sessaoConta.create({
    data: {
      id: hashSessionToken(token),
      userId: data.userId,
      contaSub: data.contaSub,
      contaSid: null,
      tipo: 'web',
      idToken: null,
      papeis: [...data.papeis],
      statusConferidoEm: data.statusConferidoEm ?? now,
      expiraEm,
      ultimoUso: now,
      ip: data.ip ?? null,
      userAgent: data.userAgent ?? null,
    },
  });
  return { token, expiraEm };
}
