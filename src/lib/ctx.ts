/**
 * O `Ctx` — primeiro argumento de toda regra de `src/lib` que toca o banco (copiado de outro app nosso).
 *
 * POR QUE ELE EXISTE
 * Nenhuma regra importa o cliente Prisma global, nem lê a sessão, nem chama `new Date()`. Tudo
 * isso chega por aqui. É o que permite:
 *
 *   - testar uma regra sem subir servidor nem banco (passe um `db` falso e um `now` fixo);
 *   - o worker e o agente chamarem exatamente a mesma função que o painel chama, com outro ator.
 *
 * Se uma regra precisar de algo que não está aqui, o campo nasce neste arquivo — nunca um
 * import direto dentro da regra.
 */
import type { Db, Role } from '@/lib/db/types';
import type { Storage } from '@/lib/storage/s3';

/**
 * Quem está pedindo.
 *
 * Três formas: a pessoa logada no painel, a máquina de render (o agente, pelo token dela) e o
 * próprio sistema (o worker, um script). A máquina não é uma pessoa: achatar as duas em `user`
 * apagaria a pergunta "quem mandou isto?" da trilha do job.
 */
export type Actor =
  | { kind: 'user'; id: string; email: string; role: Role }
  /** O agente de uma máquina, autenticado pelo token dela (`src/lib/agent/auth.ts`). */
  | { kind: 'machine'; id: string; name: string }
  /** Job de fundo: devolver tarefa de máquina que sumiu, entrega no Drive, backup. Sem dono humano. */
  | { kind: 'system'; reason: string };

/** A máquina de render, como ator. */
export type MachineActor = Extract<Actor, { kind: 'machine' }>;

/** Age em nome de uma pessoa. */
export function isHumanActor(a: Actor): a is Extract<Actor, { kind: 'user' }> {
  return a.kind === 'user';
}

/** O id do usuário por trás do ator, quando existe um. */
export function actorUserId(a: Actor): string | null {
  return isHumanActor(a) ? a.id : null;
}

/** O id da máquina por trás do ator, quando é uma. */
export function actorMachineId(a: Actor): string | null {
  return a.kind === 'machine' ? a.id : null;
}

export type Ctx = {
  /** Cliente Prisma, ou a transação em curso. A regra não escolhe: recebe. */
  db: Db;
  /** Quem está agindo. */
  user: Actor;
  /**
   * O "agora" da operação. Fixo durante todo o request: duas leituras de `ctx.now` devolvem o
   * MESMO instante — é o que impede um teste de virar o dia no meio da execução.
   */
  now: Date;
  /** Correlaciona log e resposta de erro (o `x-request-id` que o `src/proxy.ts` gera). */
  requestId?: string;
  /**
   * O bucket (R2 em produção, o S3 local no Mac) — a porta de `src/lib/storage/s3.ts`, como no
   * outro app nosso. Ausente quando as variáveis `S3_*` faltam: quem precisa dele (o upload, os links das
   * imagens) responde com a frase do que falta. O teste passa um bucket de mentira.
   */
  storage?: Storage;
};

/** Deriva um `Ctx` filho para uma transação, preservando ator, relógio e correlação. */
export function withTx(ctx: Ctx, tx: Db): Ctx {
  return { ...ctx, db: tx };
}

/** Estreita o ator para pessoa logada. Regra que exige login chama isto primeiro. */
export function requireUser(ctx: Ctx): Extract<Actor, { kind: 'user' }> {
  if (!isHumanActor(ctx.user)) {
    throw new Error(`This action requires a signed-in user (actor was "${ctx.user.kind}").`);
  }
  return ctx.user;
}
