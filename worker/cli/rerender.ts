/**
 * RENDERIZAR DE NOVO UMA CENA QUE JÁ ESTÁ NO R2 (0.8.0) — cria um job novo com a cena de um job
 * antigo, sem upload: a mesma chave do R2, o mesmo thumb, o mesmo dono. Serve para teste (a mesma
 * CENA04 em outra máquina) e é o embrião do "Render again" do painel.
 *
 *   cd /opt/rende && sudo docker compose exec -T worker npx tsx worker/cli/rerender.ts --from 2 --frames 140-179 --chunk 10
 *
 * O job novo nasce mandado, pelo mesmo `renderAgain` do "Render again" do painel (marco 6), com o
 * dono do job antigo como ator: valem as mesmas regras (a faixa de prioridade do papel dele, a cena
 * ainda no R2, o bloqueio de textura no probe, que roda de novo). O nome padrão é o do job antigo com
 * " (again)". O STDOUT tem só o número do job novo; o resto vai para o stderr.
 *
 * Saída: 0 com o número; 64 com os argumentos errados; 1 com outro erro.
 */

// PRIMEIRO import, de propósito: o `.env` tem que estar carregado antes de `db/client` ser avaliado.
import 'dotenv/config';

import type { Ctx } from '@/lib/ctx';
import { db } from '@/lib/db/client';
import { renderAgain } from '@/lib/jobs/commands';
import { serverStorage } from '@/lib/storage/server';

const USAGE = `Usage: rerender --from <JOB NUMBER> --frames <LIST> [--chunk 10] [--priority 50] [--name NAME]

Creates a new job that renders the scene of an existing job again (same R2 key, no upload),
already sent to the farm. Prints ONLY the new job number on stdout.`;

class UsageError extends Error {}

interface RerenderArgs {
  readonly from: number;
  readonly frames: string;
  readonly chunk: number | null;
  readonly priority: number | null;
  readonly name: string | null;
}

function parseArgs(argv: readonly string[]): RerenderArgs | 'help' {
  const got = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    if (arg === '--help' || arg === '-h') return 'help';
    if (!['--from', '--frames', '--chunk', '--priority', '--name'].includes(arg)) throw new UsageError(`Unknown option "${arg}".`);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) throw new UsageError(`${arg} needs a value.`);
    got.set(arg, next.trim());
    i += 1;
  }
  const int = (flag: string): number | null => {
    const raw = got.get(flag);
    if (raw === undefined) return null;
    const value = Number(raw);
    if (!Number.isSafeInteger(value)) throw new UsageError(`${flag} must be a whole number; got "${raw}".`);
    return value;
  };
  const from = int('--from');
  const frames = got.get('--frames');
  if (from === null) throw new UsageError('--from is required.');
  if (frames === undefined || frames === '') throw new UsageError('--frames is required.');
  return { from, frames, chunk: int('--chunk'), priority: int('--priority'), name: got.get('--name') ?? null };
}

function say(line: string): void {
  process.stderr.write(`${line}\n`);
}

async function main(): Promise<number> {
  let args: RerenderArgs | 'help';
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    say(`rerender: ${error.message}\n\n${USAGE}`);
    return 64;
  }
  if (args === 'help') {
    say(USAGE);
    return 0;
  }

  const old = await db.job.findUnique({
    where: { number: args.from },
    select: { name: true, owner: { select: { id: true, email: true, role: true } } },
  });
  if (old === null) {
    say(`rerender: job #${args.from} does not exist.`);
    return 1;
  }

  const storage = serverStorage();
  const ctx: Ctx = {
    db,
    user: { kind: 'user', id: old.owner.id, email: old.owner.email, role: old.owner.role },
    now: new Date(),
    ...(storage === undefined ? {} : { storage }),
  };
  const created = await renderAgain(ctx, {
    number: args.from,
    name: args.name ?? `${old.name} (again)`,
    frames: args.frames,
    ...(args.chunk === null ? {} : { chunkSize: args.chunk }),
    ...(args.priority === null ? {} : { priority: args.priority }),
  });
  say(`rerender: job #${created.number} created from job #${args.from} (${created.status}), frames ${args.frames}.`);
  process.stdout.write(`${created.number}\n`);
  return 0;
}

main()
  .then((code) => db.$disconnect().finally(() => process.exit(code)))
  .catch((error: unknown) => {
    say(`rerender: ${error instanceof Error ? error.message : String(error)}`);
    void db.$disconnect().finally(() => process.exit(1));
  });
