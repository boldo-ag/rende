/**
 * O SETUP DO `npm run test:db`: cria (se faltar) e migra o banco `rende_test` no Postgres LOCAL, e
 * passa a URL dele para os testes (`inject('databaseUrl')`).
 *
 * Travas, todas antes de tocar em qualquer coisa:
 *   - a `DATABASE_URL` (o banco de dev, de onde sai o servidor) tem que ser desta máquina;
 *   - o banco de teste também, e o NOME dele tem que terminar em `_test` — os testes apagam as
 *     tabelas a cada caso, e um `TEST_DATABASE_URL` apontando para o banco de dev o apagaria.
 */
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { config } from 'dotenv';
import type { TestProject } from 'vitest/node';

import { assertLocalDevelopment, isLocalDatabaseUrl } from '../../src/lib/dev/local-database';

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

/** O banco de dev → o de teste: o mesmo servidor, o banco `rende_test`. */
function testDatabaseUrl(base: string): string {
  const url = new URL(base);
  url.pathname = '/rende_test';
  return url.toString();
}

export default async function setup(project: TestProject): Promise<void> {
  config({ quiet: true });
  const base = assertLocalDevelopment('test:db', process.env);
  const testUrl = process.env['TEST_DATABASE_URL'] ?? testDatabaseUrl(base);
  const name = decodeURIComponent(new URL(testUrl).pathname.replace(/^\//u, ''));
  if (!isLocalDatabaseUrl(testUrl)) throw new Error('test:db only runs against a database on this machine.');
  if (!/^[a-z0-9_]+_test$/u.test(name)) throw new Error(`test:db wipes its database: the name has to end in _test (got "${name}").`);

  const admin = new PrismaClient({ adapter: new PrismaPg({ connectionString: base }) });
  try {
    const found = await admin.$queryRaw<Array<{ one: number }>>`SELECT 1 AS one FROM pg_database WHERE datname = ${name}`;
    // O nome já foi conferido pela expressão acima: só letras minúsculas, números e `_`.
    if (found.length === 0) await admin.$executeRawUnsafe(`CREATE DATABASE "${name}"`);
  } finally {
    await admin.$disconnect();
  }

  // O CLI do próprio projeto (sem `npx`), calado quando dá certo; quando falha, a saída dele vem no erro.
  const prisma = join(process.cwd(), 'node_modules', '.bin', 'prisma');
  try {
    execFileSync(prisma, ['migrate', 'deploy'], { env: { ...process.env, DATABASE_URL: testUrl }, stdio: 'pipe' });
  } catch (error) {
    const output = (error as { stdout?: Buffer; stderr?: Buffer }) ?? {};
    throw new Error(`test:db could not migrate ${name}:\n${output.stdout?.toString() ?? ''}${output.stderr?.toString() ?? ''}`);
  }
  project.provide('databaseUrl', testUrl);
}
