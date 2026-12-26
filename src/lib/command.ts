/**
 * As costuras que TODO comando repete (portadas do `src/lib/commands/shared.ts` de outro app nosso):
 * validar a entrada e transacionar. A autorização mora em `src/lib/auth/permissions.ts`, e a
 * linha do tempo do job em `src/lib/jobs/events.ts`.
 *
 * NÃO É UM COMANDO. Nada aqui recebe entrada de gente nem escreve sozinho.
 *
 * O que mudou na cópia: `runInTx` repete a transação inteira quando o Postgres a derruba por
 * DEADLOCK (`40P01`) ou por conflito de serialização (`40001`). A fila trava as linhas sempre na
 * mesma ordem (as tarefas, depois o job, depois a máquina — `src/lib/jobs/queue.ts`), o que torna
 * o deadlock raro; raro não é nunca, e a resposta certa a ele é repetir, não devolver 500.
 */

import type { z } from 'zod';

import { withTx, type Ctx } from '@/lib/ctx';
import type { Db, PrismaClient, TransactionClient } from '@/lib/db/types';
import { fromZodError } from '@/lib/errors';

// ─────────────────────────────── Validação ───────────────────────────────

/**
 * A entrada é validada NO COMANDO, mesmo quando a rota já validou: o comando tem vários
 * chamadores (a rota, o script de dev, o teste), e a validação que mora no chamador é a que um
 * deles esquece.
 */
export function parseInput<S extends z.ZodType>(schema: S, input: unknown): z.infer<S> {
  const result = schema.safeParse(input);
  if (!result.success) throw fromZodError(result.error);
  return result.data as z.infer<S>;
}

// ──────────────────────────────── Transação ────────────────────────────────

export interface TxOptions {
  /** Quanto a transação pode durar (padrão do Prisma: 5 s). */
  readonly timeout?: number;
  /** Quanto esperar por uma conexão livre do pool (padrão do Prisma: 2 s). */
  readonly maxWait?: number;
  /** O nome da transação no log das lentas (`heartbeat`, `frame`…). Não vai para o Prisma. */
  readonly label?: string;
}

/** O que vai para o Prisma: só o tempo e a espera (o `label` é nosso). */
type PrismaTxOptions = Omit<TxOptions, 'label'>;

type TxRunner = <T>(fn: (tx: TransactionClient) => Promise<T>, options?: PrismaTxOptions) => Promise<T>;

// ─────────────────────────────── As transações lentas ───────────────────────────────

/**
 * O LOG DAS TRANSAÇÕES LENTAS (0.8.1, a queda de 13/10/2026): toda transação mede a ESPERA (do
 * pedido até o Prisma entregar a conexão com o `BEGIN` feito: o pool cheio aparece aqui) e o tempo
 * SEGURANDO (do `BEGIN` ao fim do `COMMIT`: é o tempo em que as travas dela ficam presas). Passou de
 * `RENDE_SLOW_TX_MS` (padrão 1000 ms) em qualquer uma das duas, uma linha JSON vai para o stderr.
 * `RENDE_SLOW_TX_MS=0` loga toda transação (o teste de carga lê esse log).
 *
 * É a única leitura do ambiente em `src/lib` fora da borda: um botão de observação, lido uma vez, que
 * não muda regra nenhuma.
 */
const SLOW_TX_MS = ((): number => {
  const raw = process.env['RENDE_SLOW_TX_MS']?.trim() ?? '';
  const value = raw === '' ? Number.NaN : Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : 1000;
})();

/** O que se mede de uma transação. */
export interface TxTiming {
  readonly label: string;
  /** Do pedido até a conexão com o `BEGIN` feito (o pool cheio, o `maxWait`). */
  readonly waitMs: number;
  /** Do `BEGIN` ao fim do `COMMIT` (ou do erro): o tempo com as travas presas. */
  readonly heldMs: number;
  readonly attempt: number;
  readonly ok: boolean;
}

/** Mede a transação que acabou (deu certo ou não) e, se passou do limite, põe no log. */
function noteTransaction(label: string, attempt: number, ok: boolean, requested: number, began: number | null): void {
  const ended = performance.now();
  // Sem `BEGIN` (o pool não deu conexão a tempo): tudo foi espera.
  const start = began ?? ended;
  const timing: TxTiming = { label, waitMs: Math.round(start - requested), heldMs: Math.round(ended - start), attempt, ok };
  if (SLOW_TX_MS > 0 && timing.waitMs < SLOW_TX_MS && timing.heldMs < SLOW_TX_MS) return;
  console.error(JSON.stringify({ ts: new Date().toISOString(), level: SLOW_TX_MS === 0 ? 'info' : 'warn', svc: 'db', msg: 'transaction timing', ...timing }));
}

/** Os códigos do Postgres que pedem "tente de novo": deadlock e conflito de serialização. */
const RETRYABLE_SQLSTATES: ReadonlySet<string> = new Set(['40P01', '40001']);

/** Quantas vezes uma transação derrubada por deadlock é repetida antes de desistir. */
const MAX_TX_TRIES = 4;

/** O Postgres derrubou a transação por deadlock ou conflito? (Pelo Prisma ou pelo adapter.) */
export function isRetryableTxError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const known = error as { code?: unknown; meta?: { driverAdapterError?: { cause?: { code?: unknown; originalCode?: unknown } } } };
  // P2034: "Transaction failed due to a write conflict or a deadlock. Please retry your transaction".
  if (known.code === 'P2034') return true;
  const cause = known.meta?.driverAdapterError?.cause;
  const sqlstate = cause?.originalCode ?? cause?.code;
  return typeof sqlstate === 'string' && RETRYABLE_SQLSTATES.has(sqlstate);
}

/**
 * Roda `fn` numa transação. `ctx.db` pode já SER uma transação (comando dentro de comando): aí
 * `fn` roda nela mesma, sem savepoint e sem repetir — quem repete é a transação de fora, a única
 * que o Postgres derruba inteira. O cliente de dentro de um `$transaction` do Prisma 7 ainda tem
 * `$transaction` (para savepoint), mas não tem `$connect`: é assim que ele é reconhecido. Sem
 * `$transaction` (o banco falso dos testes), roda com o `ctx` como está.
 *
 * `options` vai SEMPRE como cópia nova: o Prisma escreve no objeto que recebeu, e um objeto
 * compartilhado contamina a próxima transação (bug real do Planner).
 */
export async function runInTx<C extends Ctx, T>(ctx: C, fn: (tx: C) => Promise<T>, options?: TxOptions): Promise<T> {
  const candidate = ctx.db as Partial<PrismaClient>;
  if (typeof candidate.$transaction !== 'function' || typeof candidate.$connect !== 'function') return fn(ctx);
  const run = candidate.$transaction.bind(candidate) as TxRunner;
  const { label = 'tx', ...prismaOptions } = options ?? {};
  for (let attempt = 1; ; attempt += 1) {
    const requested = performance.now();
    let began: number | null = null;
    try {
      // O `Ctx` filho é o `withTx` de `src/lib/ctx.ts`, preservando os campos a mais (o `timing` do agente).
      const result = await run(
        (client: TransactionClient) => {
          began = performance.now();
          return fn({ ...ctx, ...withTx(ctx, client as Db) });
        },
        options === undefined ? undefined : { ...prismaOptions },
      );
      noteTransaction(label, attempt, true, requested, began);
      return result;
    } catch (error) {
      noteTransaction(label, attempt, false, requested, began);
      if (attempt >= MAX_TX_TRIES || !isRetryableTxError(error)) throw error;
      // Espera curta e crescente: quem ganhou o deadlock termina, e a repetição passa.
      await new Promise((resolve) => setTimeout(resolve, 20 * attempt));
    }
  }
}

