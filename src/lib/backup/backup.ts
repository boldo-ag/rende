/**
 * O BACKUP DO BANCO (marco 4) — as contas puras; quem roda o `pg_dump` e sobe o arquivo é o worker
 * (`worker/backup.ts`).
 *
 * De hora em hora, `pg_dump -Fc` do banco inteiro vai para o R2 em `backups/rende-<data>.dump`
 * (`src/lib/storage/keys.ts`); a regra de 30 dias do bucket apaga os antigos. Antes de subir, o
 * arquivo é conferido: tem que começar com a assinatura do formato custom (`PGDMP`) e ter um tamanho
 * mínimo — um banco vazio dá um dump de 1 a 2 KB, e o Rende com as tabelas já passa de 10 KB (a
 * mesma régua do backup de outro app nosso, script interno).
 *
 * A SENHA DO BANCO NUNCA VAI NA LINHA DE COMANDO (ela apareceria no `ps`): a `DATABASE_URL` vira as
 * variáveis `PG*` do ambiente do `pg_dump`, sem os parâmetros que só o Prisma entende
 * (`connection_limit`, `schema`), que o `libpq` recusaria.
 */

/** De quanto em quanto tempo. */
export const BACKUP_EVERY_MS = 60 * 60 * 1000;

/** O primeiro, depois que o worker sobe (o deploy não vira um backup na hora). */
export const BACKUP_FIRST_DELAY_MS = 5 * 60 * 1000;

/** Depois de um backup que falhou, a próxima tentativa. */
export const BACKUP_RETRY_MS = 10 * 60 * 1000;

/** Menos que isto não é o Rende: é um banco vazio, ou um dump cortado. */
export const MIN_DUMP_BYTES = 10_000;

/** O começo de todo arquivo do `pg_dump -Fc`. */
const CUSTOM_DUMP_MAGIC = 'PGDMP';

/** O ambiente do `pg_dump`: o servidor, a porta, o banco, quem, e a senha. */
export interface PgEnvironment {
  readonly PGHOST: string;
  readonly PGPORT: string;
  readonly PGDATABASE: string;
  readonly PGUSER: string;
  readonly PGPASSWORD: string;
}

/** A `DATABASE_URL` do Prisma → as variáveis `PG*` (e uma descrição sem a senha, para o log). */
export function pgEnvironment(databaseUrl: string): { readonly env: PgEnvironment; readonly display: string } {
  let url: URL;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw new Error('DATABASE_URL is not a URL.');
  }
  if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') throw new Error('DATABASE_URL is not a postgresql:// URL.');
  const database = decodeURIComponent(url.pathname.replace(/^\//u, ''));
  if (database === '') throw new Error('DATABASE_URL has no database name.');
  const env: PgEnvironment = {
    PGHOST: url.hostname,
    PGPORT: url.port === '' ? '5432' : url.port,
    PGDATABASE: database,
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
  };
  return { env, display: `${env.PGUSER}@${env.PGHOST}:${env.PGPORT}/${env.PGDATABASE}` };
}

/** O que conferir num dump antes de subir: a assinatura e o tamanho. `null`: está bom. */
export function dumpProblem(head: Uint8Array, bytes: number): string | null {
  const magic = new TextDecoder().decode(head.subarray(0, CUSTOM_DUMP_MAGIC.length));
  if (magic !== CUSTOM_DUMP_MAGIC) return 'the file is not a pg_dump custom-format dump';
  if (bytes < MIN_DUMP_BYTES) return `the dump has ${bytes} bytes, less than the ${MIN_DUMP_BYTES} a real Rende database has`;
  return null;
}

/** Quando roda o próximo, depois de um que deu certo (ou não). */
export function nextBackupAt(now: Date, ok: boolean): Date {
  return new Date(now.getTime() + (ok ? BACKUP_EVERY_MS : BACKUP_RETRY_MS));
}
