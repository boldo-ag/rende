/**
 * O TOKEN DE UMA MÁQUINA, DIRETO DO SERVIDOR (0.8.0) — para o token ir do banco de produção para a
 * VM (ou a torre) sem passar pela tela, pelo chat ou pela área de transferência de ninguém.
 *
 *   cd /opt/rende && sudo docker compose exec -T worker npx tsx worker/cli/machine-token.ts --name VM-01 --kind CLOUD \
 *     | ssh vm 'umask 077 && cat > ~/rende-agent.token'
 *
 * Cria a máquina se ela não existe (aí `--kind` é obrigatório: TOWER, CLOUD ou MAC) e dá um token
 * NOVO — o anterior para de valer na hora (o mesmo `createMachine` / `issueMachineToken` do "Add
 * machine" e do "New token" do painel, pelo `ensureMachineToken`, com o ator `system`).
 *
 * O STDOUT TEM SÓ O TOKEN (e um fim de linha): é o que deixa mandar pelo cano. Todo o resto — o que
 * aconteceu, os erros — vai para o stderr, e o token nunca vai para log nenhum. O token é o mesmo
 * que o painel mostraria uma vez: no banco fica só o SHA-256 dele.
 *
 * Roda dentro da imagem do `worker` (o `Dockerfile` copia `worker/`, `src/`, o `tsx` e o cliente
 * Prisma gerado), com a `DATABASE_URL` do compose. No Mac, com a do `.env`: `(umask 077; npx tsx
 * worker/cli/machine-token.ts --name MAC-X --kind MAC > ~/.rende/mac-x.token)` (o agente exige 0600).
 *
 * Saída: 0 com o token; 64 com os argumentos errados; 1 com outro erro.
 */

// PRIMEIRO import, de propósito: o `.env` tem que estar carregado antes de `db/client` ser avaliado.
// No container as variáveis vêm do compose, e o dotenv não sobrescreve nada.
import 'dotenv/config';

import type { Ctx } from '@/lib/ctx';
import { db } from '@/lib/db/client';
import { ensureMachineToken, MACHINE_KINDS } from '@/lib/machines/commands';

const USAGE = `Usage: machine-token --name <MACHINE> [--kind TOWER|CLOUD|MAC]

Creates the machine if it does not exist yet (then --kind is required), issues a NEW token for it
(the old one stops working right away) and prints ONLY the token on stdout, so it can be piped:

  ... exec -T worker npx tsx worker/cli/machine-token.ts --name VM-01 --kind CLOUD | ssh vm 'cat > token'

Everything else goes to stderr.`;

/** Um erro de uso: a frase vai para o stderr, com o uso, e a saída é 64 (`EX_USAGE`). */
class UsageError extends Error {}

interface MachineTokenArgs {
  readonly name: string;
  readonly kind: (typeof MACHINE_KINDS)[number] | null;
}

function parseMachineTokenArgs(argv: readonly string[]): MachineTokenArgs | 'help' {
  let name: string | null = null;
  let kind: string | null = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    const value = (): string => {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) throw new UsageError(`${arg} needs a value.`);
      i += 1;
      return next;
    };
    if (arg === '--help' || arg === '-h') return 'help';
    if (arg === '--name') name = value().trim();
    else if (arg === '--kind') kind = value().trim().toUpperCase();
    else throw new UsageError(`Unknown option "${arg}".`);
  }
  if (name === null || name === '') throw new UsageError('--name is required.');
  if (kind !== null && !(MACHINE_KINDS as readonly string[]).includes(kind)) throw new UsageError(`--kind must be TOWER, CLOUD or MAC; got "${kind}".`);
  return { name, kind: kind as MachineTokenArgs['kind'] };
}

function say(line: string): void {
  process.stderr.write(`${line}\n`);
}

async function main(): Promise<number> {
  let args: MachineTokenArgs | 'help';
  try {
    args = parseMachineTokenArgs(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    say(`machine-token: ${error.message}\n\n${USAGE}`);
    return 64;
  }
  if (args === 'help') {
    say(USAGE);
    return 0;
  }
  const ctx: Ctx = { db, user: { kind: 'system', reason: 'machine-token cli' }, now: new Date() };
  const issued = await ensureMachineToken(ctx, { name: args.name, kind: args.kind });
  if (!issued.created && args.kind !== null && args.kind !== issued.machine.kind) {
    say(`machine-token: ${issued.machine.name} is a ${issued.machine.kind} machine; --kind ${args.kind} did not change it.`);
  }
  // O token, e só ele, no stdout.
  process.stdout.write(`${issued.token}\n`);
  say(
    issued.created
      ? `machine-token: created ${issued.machine.name} (${issued.machine.kind}) and wrote its token (${issued.prefix}…) to stdout. Only its SHA-256 is in the database.`
      : `machine-token: new token for ${issued.machine.name} (${issued.prefix}…) written to stdout; the old one stopped working. Only its SHA-256 is in the database.`,
  );
  return 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    say(`machine-token: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  })
  .finally(() => void db.$disconnect());
