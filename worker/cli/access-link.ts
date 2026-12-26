/**
 * O LINK PARA ENTRAR, DIRETO DO SERVIDOR (22/12/2026, etapa 8b) — quem tem o terminal do servidor manda na farm.
 *
 *   sudo rende link
 *
 * Num Rende novo, sem ninguém: o link do Setup, que cria a conta master (cada vez que roda, o de antes morre).
 * Com `--email ana@example.com`: uma senha nova para a pessoa, a master inclusive. É a saída para quem perdeu a senha
 * sem email configurado.
 *
 * Só no login próprio: com a Conta ligada, ele recusa. O STDOUT tem só o link; ele vale 7 dias, uma vez.
 */

// PRIMEIRO import, de propósito: o `.env` tem que estar carregado antes de `db/client` ser avaliado.
import 'dotenv/config';

import { loginMode } from '@/lib/auth/mode';
import type { Ctx } from '@/lib/ctx';
import { db } from '@/lib/db/client';
import { serverLink } from '@/lib/people/people';

const USAGE = 'Usage: npx tsx worker/cli/access-link.ts [--email person@example.com]';

const say = (line: string): void => void process.stderr.write(`${line}\n`);

async function main(argv: readonly string[]): Promise<number> {
  const [flag, email, ...rest] = argv;
  if ((flag !== undefined && flag !== '--email') || (flag === '--email' && email === undefined) || rest.length > 0) {
    say(USAGE);
    return 64;
  }
  if (loginMode() !== 'password') {
    say('access-link: this server signs people in somewhere else (the CONTA_* variables are set).');
    return 1;
  }
  const ctx: Ctx = { db, user: { kind: 'system', reason: 'access-link cli' }, now: new Date() };
  const link = await serverLink(ctx, email ?? null);
  say(link.kind === 'setup' ? 'Open this link to create the first account. It works once, for 7 days:' : `A new password for ${email}. The link works once, for 7 days:`);
  process.stdout.write(`${link.url}\n`);
  return 0;
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    say(`access-link: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  })
  .finally(() => void db.$disconnect());
