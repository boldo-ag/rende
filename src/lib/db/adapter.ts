/**
 * O ADAPTADOR DO POSTGRES (0.8.1, a queda de 13/10/2026) — o `PrismaPg` com o pool configurado de
 * propósito e uma trava contra a conexão que volta para o pool no meio de uma transação.
 *
 * A CONEXÃO QUE VOLTAVA ABERTA (o bug do Prisma 7.8 + `@prisma/adapter-pg` 7.8, reproduzido aqui
 * em 13/10/2026): quando uma transação desiste de esperar conexão (`maxWait`, "Unable to start a
 * transaction in the given time"), o pedido ao pool continua vivo por trás. Quando a conexão chega,
 * o adapter manda `BEGIN` e o Prisma a "desfaz" com `rollback()` — que no adapter só devolve a
 * conexão ao pool, SEM mandar `ROLLBACK` (no caminho normal o Prisma manda o `ROLLBACK` antes). A
 * conexão volta ao pool DENTRO de uma transação: a próxima consulta solta que a pega (o carimbo do
 * token da máquina, `authenticateMachine`) roda dentro dela, não grava de verdade e SEGURA a trava da
 * linha — e todo pedido seguinte daquela máquina para no carimbo, segurando outra conexão. O pool
 * enche, mais transações desistem de esperar, mais conexões voltam abertas. Foi o que transformou um
 * engasgo de segundos numa queda de minutos.
 *
 * A TRAVA: cada transação do adapter lembra se o `COMMIT` ou o `ROLLBACK` dela já foi mandado; o
 * `rollback()` de uma que ainda está aberta manda o `ROLLBACK` antes de devolver a conexão.
 *
 * O POOL (o `pg.Pool` que o adapter cria):
 *   - `max`: o `connection_limit` da `DATABASE_URL` (o compose diz 10), ou 10. O `pg` não lê esse
 *     parâmetro da URL (é do Prisma 5/6); sem isto valia o padrão do `pg`, também 10, por acaso.
 *   - `connectionTimeoutMillis` (5 s): pedir conexão com o pool cheio falha em 5 s, em vez de esperar
 *     para sempre. É menor que o `maxWait` das transações da fila (10 s): o pool desiste primeiro, e
 *     o pedido sai da fila dele (não sobra pedido de conexão órfão).
 *   - `lock_timeout` (5 s) em cada sessão: nenhuma instrução espera uma trava por mais que isso. A
 *     transação de 54 s da queda esperou trava; agora ela falha em 5 s, devolve a conexão, e o agente
 *     tenta de novo (a resposta é 500, que ele repete).
 *   - `idle_in_transaction_session_timeout` (30 s) em cada sessão: uma transação esquecida aberta
 *     morre em 30 s (o Prisma desiste das dele em 20 s), e as travas dela com ela.
 */

import { PrismaPg } from '@prisma/adapter-pg';

/** O tamanho do pool sem `connection_limit` na URL (o padrão do `pg`). */
export const DEFAULT_POOL_SIZE = 10;

/** Quanto esperar por uma conexão do pool antes de falhar. */
export const POOL_CONNECT_TIMEOUT_MS = 5_000;

/** Quanto uma instrução espera por uma trava. */
export const LOCK_TIMEOUT_MS = 5_000;

/** Quanto uma transação aberta pode ficar parada antes de o Postgres derrubar a sessão. */
export const IDLE_IN_TRANSACTION_MS = 30_000;

/** O `connection_limit` da URL (o do compose), ou o padrão. */
export function poolSizeOf(connectionString: string): number {
  try {
    const raw = new URL(connectionString).searchParams.get('connection_limit');
    const size = raw === null ? Number.NaN : Number(raw);
    return Number.isInteger(size) && size > 0 && size <= 100 ? size : DEFAULT_POOL_SIZE;
  } catch {
    return DEFAULT_POOL_SIZE;
  }
}

type PgAdapter = Awaited<ReturnType<PrismaPg['connect']>>;
type PgTransaction = Awaited<ReturnType<PgAdapter['startTransaction']>>;
type RawQuery = Parameters<PgTransaction['executeRaw']>[0];

/** O fim de uma transação (`COMMIT`, `ROLLBACK`), e não o `ROLLBACK TO SAVEPOINT` de dentro dela. */
function endsTransaction(sql: string): boolean {
  return /^\s*(COMMIT|ROLLBACK)\s*;?\s*$/iu.test(sql);
}

/** A transação que não volta para o pool aberta: `rollback()` manda o `ROLLBACK` que faltar. */
function guardTransaction(tx: PgTransaction): PgTransaction {
  let open = true;
  const executeRaw = tx.executeRaw.bind(tx);
  const release = tx.rollback.bind(tx);
  const commit = tx.commit.bind(tx);
  tx.executeRaw = async (query: RawQuery) => {
    const result = await executeRaw(query);
    if (endsTransaction(query.sql)) open = false;
    return result;
  };
  tx.commit = async () => {
    open = false;
    return commit();
  };
  tx.rollback = async () => {
    if (open) {
      open = false;
      // A conexão que não responde ao ROLLBACK quebrou: o `pg` a tira do pool sozinho.
      await executeRaw({ sql: 'ROLLBACK', args: [], argTypes: [] }).catch(() => undefined);
    }
    return release();
  };
  return tx;
}

/** O `PrismaPg` cujas transações nunca voltam abertas para o pool. */
class GuardedPrismaPg extends PrismaPg {
  override async connect(): Promise<PgAdapter> {
    const adapter = await super.connect();
    const start = adapter.startTransaction.bind(adapter);
    adapter.startTransaction = async (isolationLevel) => guardTransaction(await start(isolationLevel));
    return adapter;
  }
}

export interface AdapterOptions {
  /** Troca o tamanho do pool (os testes usam 1, para encher o pool de propósito). */
  readonly max?: number;
  readonly connectionTimeoutMillis?: number;
  readonly lockTimeoutMs?: number;
  readonly idleInTransactionMs?: number;
}

/** O adaptador do Rende para esta `DATABASE_URL`. */
export function createAdapter(connectionString: string, options: AdapterOptions = {}): PrismaPg {
  const lock = options.lockTimeoutMs ?? LOCK_TIMEOUT_MS;
  const idle = options.idleInTransactionMs ?? IDLE_IN_TRANSACTION_MS;
  return new GuardedPrismaPg({
    connectionString,
    max: options.max ?? poolSizeOf(connectionString),
    connectionTimeoutMillis: options.connectionTimeoutMillis ?? POOL_CONNECT_TIMEOUT_MS,
    options: `-c lock_timeout=${lock} -c idle_in_transaction_session_timeout=${idle}`,
  });
}
