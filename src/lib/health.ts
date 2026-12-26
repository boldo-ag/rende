/**
 * O health check (copiado de outro app nosso).
 *
 * POR QUE ELE NÃO MORA NO `route.ts`
 * Nenhuma lógica em route handler, e um motivo a mais, de lint: `src/app/**` está proibido de
 * importar `@/lib/db/*`. O handler não consegue alcançar o cliente Prisma — então a composição
 * "singleton do processo + probe" acontece aqui.
 *
 * A DIVISÃO DO ARQUIVO
 *  - `probeDatabase(db)` é pura: recebe o cliente e roda num teste com um duplo, sem Postgres.
 *  - `readHealth()` é a composição: pega o singleton e chama as sondas.
 *
 * POR QUE O `import()` É DINÂMICO
 * `src/lib/db/client.ts` LANÇA no import quando `DATABASE_URL` não está setada. Import estático
 * faria isso acontecer no build e em todo boot. Um endpoint de saúde que derruba o processo por
 * configuração faltando é o oposto do que ele existe para fazer: falta de `DATABASE_URL` tem que
 * virar `503` com `{"db":{"ok":false}}`, não um container em laço de restart.
 *
 * O corpo da resposta é lido por gente e por máquina: fica em inglês.
 */
import type { Db } from './db/types';

/**
 * O que se sabe sobre o banco. Sem detalhe do erro: o endpoint é público. `busy` (0.8.1): o banco não
 * respondeu em `DB_PROBE_TIMEOUT_MS` — o pool cheio, uma trava presa. O `/ready` responde 503 na hora,
 * em vez de ficar pendurado junto com o resto.
 */
export type DatabaseHealth =
  | { readonly ok: true; readonly latencyMs: number }
  | { readonly ok: false; readonly reason: 'unreachable' | 'busy' };

/** Quanto o `/ready` espera o banco antes de dizer `busy`. */
export const DB_PROBE_TIMEOUT_MS = 3_000;

class ProbeTimeout extends Error {}

/** A promessa, ou `ProbeTimeout` depois de `ms`. A consulta que passou do tempo segue sozinha. */
function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ProbeTimeout()), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * O SCHEMA e o CLIENTE concordam? A armadilha que outro app nosso pegou três vezes num dia (02/09):
 * migration aplicada e cliente não regerado (ou o contrário), e o processo rodando com um
 * cliente que não conhece as colunas. É sempre erro de DEPLOY, e sempre parece erro de código.
 */
export type SchemaHealth =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'stale-client' };

/** O corpo de `GET /api/health/ready`. */
export interface HealthReport {
  readonly ok: boolean;
  readonly version: string;
  readonly db: DatabaseHealth;
  readonly schema: SchemaHealth;
}

/**
 * A versão que o app reporta. Vem de `env.RENDE_VERSION`, injetada no build por `next.config.ts`
 * (a versão do `package.json`, ou o que o build passar). `dev` cobre rodar fora do build do Next.
 */
export const APP_VERSION: string = process.env.RENDE_VERSION ?? 'dev';

/**
 * Um round-trip real até o Postgres. `SELECT 1` e não uma contagem de tabela: o que se quer saber
 * é se o pool responde. `performance.now()` porque isto é medição de relógio de parede.
 */
export async function probeDatabase(db: Db, timeoutMs: number = DB_PROBE_TIMEOUT_MS): Promise<DatabaseHealth> {
  const startedAt = performance.now();
  try {
    await within(db.$queryRaw`SELECT 1`, timeoutMs);
    return { ok: true, latencyMs: Math.round(performance.now() - startedAt) };
  } catch (error) {
    if (error instanceof ProbeTimeout) {
      console.error(`[health] database probe took more than ${timeoutMs} ms`);
      return { ok: false, reason: 'busy' };
    }
    console.error('[health] database probe failed', error);
    return { ok: false, reason: 'unreachable' };
  }
}

/**
 * Um SELECT das colunas que as tabelas de hoje têm: a sessão (e a pessoa por trás dela) e a fila
 * (a tarefa, que toda escrita do agente toca, com o job e a máquina — as colunas da migration
 * `fila`). Cliente velho ou migration faltando estoura AQUI, e o motivo vai para o log.
 */
export async function probeSchema(db: Db, timeoutMs: number = DB_PROBE_TIMEOUT_MS): Promise<SchemaHealth> {
  try {
    await within(probeSchemaQueries(db), timeoutMs);
    return { ok: true };
  } catch (error) {
    // Lento não é velho: o banco acabou de responder ao `SELECT 1`, e o schema não se sabe — não acusa.
    if (error instanceof ProbeTimeout) return { ok: true };
    console.error('[health] schema and Prisma client disagree — run `npm run db:generate` and `npm run db:deploy`', error);
    return { ok: false, reason: 'stale-client' };
  }
}

async function probeSchemaQueries(db: Db): Promise<void> {
  await db.sessaoConta.findFirst({
    select: { id: true, expiraEm: true, ultimoUso: true, user: { select: { id: true, role: true, disabledAt: true, contaSub: true } } },
  });
  await db.task.findFirst({
    select: { id: true, leaseUntil: true, failures: true, job: { select: { tasksFailed: true, framesDone: true } }, machine: { select: { lastJobId: true } } },
  });
}

/** O relatório completo. Nunca lança: é o contrato de um endpoint de saúde. */
export async function readHealth(): Promise<HealthReport> {
  let client: Db;
  try {
    ({ db: client } = await import('./db/client'));
  } catch (error) {
    // Falha ao CONSTRUIR o cliente (`DATABASE_URL` ausente, adapter recusando a connection string).
    console.error('[health] database client unavailable', error);
    return { ok: false, version: APP_VERSION, db: { ok: false, reason: 'unreachable' }, schema: { ok: false, reason: 'stale-client' } };
  }
  const database = await probeDatabase(client);
  const schema = database.ok ? await probeSchema(client) : ({ ok: false, reason: 'stale-client' } as const);
  // `ok` é a conjunção: um app que fala com o banco mas não conhece o schema dele está pior do
  // que um app fora do ar, porque ele ACEITA request e falha no meio.
  return { ok: database.ok && schema.ok, version: APP_VERSION, db: database, schema };
}
