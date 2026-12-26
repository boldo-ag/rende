/**
 * Singleton do PrismaClient (copiado de outro app nosso).
 *
 * Este é o ÚNICO arquivo do projeto autorizado a instanciar o Prisma. Uma regra em `src/lib`
 * recebe o cliente pelo `Ctx` — importar daqui dentro dela quebra a testabilidade sem servidor
 * de pé, que é a razão inteira do `Ctx` existir.
 *
 * Dois detalhes de Prisma 7:
 *  1. o bloco `datasource` do schema não tem mais `url`; a connection string chega por driver
 *     adapter (`@prisma/adapter-pg`) no runtime;
 *  2. sem adapter o construtor estoura na primeira query.
 *
 * O adapter é o de `adapter.ts` (0.8.1): o pool com tamanho, tempo de espera e `lock_timeout` de
 * propósito, e a trava contra a conexão que voltava para o pool no meio de uma transação.
 */
import { PrismaClient } from '@prisma/client';

import { createAdapter } from './adapter';

/**
 * `next dev` recarrega este módulo a cada edição; sem o cache no globalThis cada recarga abriria
 * um pool novo e o Postgres bate o limite de conexões em minutos. Em produção o módulo carrega
 * uma vez e o global não é tocado.
 */
const globalForDb = globalThis as unknown as { rendeDb?: PrismaClient };

function createClient(): PrismaClient {
  const connectionString = process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error('DATABASE_URL is not set. The database connection string is required to start Rende.');
  }

  const adapter = createAdapter(connectionString);

  return new PrismaClient({
    adapter,
    log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
  });
}

export const db: PrismaClient = globalForDb.rendeDb ?? createClient();

if (process.env.NODE_ENV !== 'production') {
  globalForDb.rendeDb = db;
}
