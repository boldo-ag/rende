/**
 * OS BACKUPS DO BUCKET (etapa 9b), para o `rende restore` do servidor.
 *
 *   docker compose … exec -T worker npx tsx worker/cli/backups.ts list            # os nomes, do mais novo para o mais velho
 *   docker compose … exec -T worker npx tsx worker/cli/backups.ts get latest      # os bytes, no STDOUT
 *   docker compose … exec -T worker npx tsx worker/cli/backups.ts get rende-2026-12-23T095523Z.dump
 *
 * Só lê. O bucket é o de fora (`BACKUP_S3_*`), se houver, ou o da farm. Não abre o banco: serve com ele vazio.
 */
import 'dotenv/config';

import { pipeline } from 'node:stream/promises';

import { ListObjectsV2Command } from '@aws-sdk/client-s3';

import { BACKUPS_PREFIX } from '@/lib/storage/keys';
import { backupStorageConfigFromEnv, createS3Storage, s3Client } from '@/lib/storage/s3';

const USAGE = 'Usage: npx tsx worker/cli/backups.ts list | get <name|latest>';

/** Os nomes têm a data em UTC: a ordem das letras é a do tempo. */
async function names(): Promise<string[]> {
  const config = backupStorageConfigFromEnv();
  const s3 = s3Client(config);
  const found: string[] = [];
  let token: string | undefined;
  do {
    const page = await s3.send(new ListObjectsV2Command({ Bucket: config.bucket, Prefix: BACKUPS_PREFIX, ...(token === undefined ? {} : { ContinuationToken: token }) }));
    for (const item of page.Contents ?? []) if (item.Key?.endsWith('.dump') === true) found.push(item.Key.slice(BACKUPS_PREFIX.length));
    token = page.NextContinuationToken;
  } while (token !== undefined);
  return found.sort().reverse();
}

async function main([command, wanted, ...rest]: readonly string[]): Promise<number> {
  if (command === 'list' && wanted === undefined) {
    for (const name of await names()) process.stdout.write(`${name}\n`);
    return 0;
  }
  if (command !== 'get' || wanted === undefined || rest.length > 0) {
    process.stderr.write(`${USAGE}\n`);
    return 64;
  }
  const all = await names();
  const name = wanted === 'latest' ? all[0] : all.find((item) => item === wanted);
  if (name === undefined) throw new Error(wanted === 'latest' ? 'there is no backup in the bucket' : `there is no ${wanted} in the bucket`);
  process.stderr.write(`${name}\n`);
  const { body } = await createS3Storage(backupStorageConfigFromEnv()).read(`${BACKUPS_PREFIX}${name}`);
  await pipeline(body, process.stdout);
  return 0;
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    process.stderr.write(`backups: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
