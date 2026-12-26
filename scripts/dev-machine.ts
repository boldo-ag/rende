/**
 * Cria uma máquina de render no banco LOCAL e imprime o token dela, uma vez.
 *
 *   npm run dev:machine -- --name TOWER-TESTE                 # TOWER
 *   npm run dev:machine -- --name VM-01 --kind CLOUD
 *   npm run dev:machine -- --name BLUE-MAC --kind MAC --token-file /tmp/mac-leo.token
 *
 * Com `--token-file`, o token vai SÓ para o arquivo (criado com permissão 0600, a que o agente exige
 * do `tokenFile`) e não aparece no terminal: é o jeito de entregar o token ao agente de verdade sem
 * ele passar pela tela, pelo histórico ou por um log.
 *
 * Rodar de novo com o mesmo nome dá um token NOVO para a mesma máquina (o anterior para de valer):
 * o token só existe nesta saída, e perdê-lo é o caso comum. É o mesmo `createMachine` /
 * `issueMachineToken` do "Add machine" do painel, com o ator `system` no lugar do admin.
 *
 * Só roda contra um Postgres desta máquina, e nunca com `NODE_ENV=production`
 * (`src/lib/dev/local-database.ts`).
 */
import 'dotenv/config';

import { rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';

import type { Ctx } from '../src/lib/ctx';
import { assertLocalDevelopment } from '../src/lib/dev/local-database';
import { createMachine, issueMachineToken } from '../src/lib/machines/commands';

const DATABASE_URL = assertLocalDevelopment('dev:machine', process.env);

const argv = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DATABASE_URL }) });

async function main(): Promise<void> {
  const name = flag('name')?.trim();
  if (name === undefined || name === '') throw new Error('Missing --name. Example: npm run dev:machine -- --name TOWER-TESTE');
  const kind = (flag('kind') ?? 'TOWER').toUpperCase();
  const ctx: Ctx = { db: prisma, user: { kind: 'system', reason: 'dev:machine' }, now: new Date() };

  const existing = await prisma.machine.findFirst({ where: { name: { equals: name, mode: 'insensitive' } }, select: { id: true, name: true } });
  const issued =
    existing === null
      ? await createMachine(ctx, { name, kind }).then((created) => ({ name: created.machine.name, token: created.token, fresh: true }))
      : await issueMachineToken(ctx, { machineId: existing.id }).then((reply) => ({ name: existing.name, token: reply.token, fresh: false }));

  console.log(`\n  Machine   ${issued.name}  ${issued.fresh ? '(new)' : '(new token; the old one stopped working)'}`);
  const tokenFile = flag('token-file');
  if (tokenFile !== undefined) {
    // Arquivo novo, só do dono (0600): o agente recusa um tokenFile que outros leem.
    const path = resolve(tokenFile);
    rmSync(path, { force: true });
    writeFileSync(path, `${issued.token}\n`, { mode: 0o600, flag: 'wx' });
    console.log(`  Token     written to ${path} (only you can read it). Only its SHA-256 is in the database.\n`);
    console.log(`  Agent:       RENDE_TOKEN_FILE=${path} npm run agent:dev\n`);
    return;
  }
  console.log(`  Token     ${issued.token}`);
  console.log('            Shown once. Only its SHA-256 is in the database.\n');
  console.log(`  Fake agent:  RENDE_AGENT_TOKEN=${issued.token} npm run fake-agent\n`);
}

main()
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => void prisma.$disconnect());
