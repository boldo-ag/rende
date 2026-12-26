/**
 * Prepara o bucket do Rende: cria, põe o CORS e a regra dos 30 dias — no S3 local do dev (o RustFS do
 * `docker/compose.dev.yml`, porta 9100), no RustFS do próprio servidor, no R2 ou no S3 de quem instala. Copiado de outro app nosso
 * (`scripts/dev-bucket.ts`, 13/10/2026), com a origem do Rende e a regra de expiração a mais. Mora em `worker/cli` desde
 * 22/12/2026 (etapa 8c): num servidor novo ele tem que existir na imagem.
 *
 *   npm run dev:bucket                                                                   # no Mac
 *   docker compose … exec -T worker npx tsx worker/cli/bucket.ts                         # no servidor (a origem é a AUTH_URL)
 *   docker compose … exec -T worker npx tsx worker/cli/bucket.ts --backups               # o bucket de fora, só do backup
 *
 * O CORS é o que deixa o NAVEGADOR mandar as partes do upload direto para o bucket e LER o `ETag`
 * da resposta: sem `ExposeHeaders: ETag`, o upload falha no fechamento ("parts missing"). O GET das
 * imagens (thumb e frames) é um `<img>`, que não precisa de CORS; ele fica na regra para o dia em
 * que a tela ler bytes. O agente não é navegador: não precisa de CORS nenhum.
 *
 * A regra de 30 dias apaga tudo do bucket (cenas, thumbs, frames e backups) — a especificação do
 * marco 4 — e aborta, depois de um dia, o upload em partes que ninguém fechou (a aba fechada no meio).
 *
 * POR ISSO ELE RECUSA UM BUCKET COM COISA DE OUTRO (etapa 9b): quem instala digita o nome de um bucket, e a regra
 * apagaria em 30 dias os arquivos da pessoa. E uma chave que só lê e grava objetos (a do R2 da empresa) não pode pôr o
 * CORS nem a regra: aí ele diz o que colar no painel do bucket, e segue.
 */
import 'dotenv/config';

import {
  CreateBucketCommand,
  DeleteObjectCommand,
  HeadBucketCommand,
  ListObjectsV2Command,
  PutBucketCorsCommand,
  PutBucketLifecycleConfigurationCommand,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';

import { ALL_PREFIXES, BACKUPS_PREFIX } from '@/lib/storage/keys';
import { backupStorageConfigFromEnv, s3Client, storageConfigFromEnv, type StorageConfig } from '@/lib/storage/s3';

/** Os dias que um objeto vive no bucket. */
const EXPIRE_DAYS = 30;

const say = (line: string): void => void process.stdout.write(`${line}\n`);

const argv = process.argv.slice(2);
const backupsOnly = argv.includes('--backups');
const originFlag = argv.indexOf('--origin');
const origin = (originFlag >= 0 ? argv[originFlag + 1] : undefined) ?? process.env['AUTH_URL'] ?? 'http://localhost:3005';

/** O CORS do bucket: o mesmo JSON que vai no painel da Cloudflare. */
function corsRules(allowedOrigin: string) {
  return [
    {
      AllowedOrigins: [allowedOrigin.replace(/\/+$/u, '')],
      AllowedMethods: ['GET', 'PUT', 'HEAD'],
      AllowedHeaders: ['*'],
      ExposeHeaders: ['ETag'],
      MaxAgeSeconds: 3600,
    },
  ];
}

const statusOf = (error: unknown): number | undefined => (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
const messageOf = (error: unknown): string => (error instanceof Error ? error.message || error.name : String(error));

async function openBucket(s3: S3Client, config: StorageConfig): Promise<void> {
  try {
    await s3.send(new HeadBucketCommand({ Bucket: config.bucket }));
    say(`  bucket ${config.bucket} found (${config.endpoint})`);
  } catch (error) {
    const status = statusOf(error);
    // Um HEAD não traz a frase do erro: sem isto, saía só "UnknownError".
    const why = status === 403 ? 'it refused the keys' : status === undefined ? messageOf(error) : `it answered HTTP ${status}`;
    if (status !== 404) throw new Error(`could not open the bucket ${config.bucket} at ${config.endpoint}: ${why}. Check the address, the name and the keys.`);
    await s3.send(new CreateBucketCommand({ Bucket: config.bucket }));
    say(`  bucket ${config.bucket} created (${config.endpoint})`);
  }
}

/** O que está na raiz do bucket e não é do Rende. */
async function strangers(s3: S3Client, bucket: string): Promise<string[]> {
  const out = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Delimiter: '/', MaxKeys: 1000 }));
  const names = [...(out.CommonPrefixes ?? []).map((item) => item.Prefix ?? ''), ...(out.Contents ?? []).map((item) => item.Key ?? '')];
  return names.filter((name) => name !== '' && !ALL_PREFIXES.includes(name));
}

/** Escreve e apaga um arquivo: a chave que só lê passa em tudo e falha no primeiro job. */
async function tryWriting(s3: S3Client, bucket: string): Promise<void> {
  const Key = `${BACKUPS_PREFIX}.rende-check`;
  try {
    await s3.send(new PutObjectCommand({ Bucket: bucket, Key, Body: 'ok', ContentLength: 2 }));
    await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key }));
  } catch (error) {
    throw new Error(`the keys cannot write to the bucket ${bucket}: ${messageOf(error)}`);
  }
}

async function main(): Promise<void> {
  const config = backupsOnly ? backupStorageConfigFromEnv() : storageConfigFromEnv();
  const s3 = s3Client(config);

  await openBucket(s3, config);
  const others = await strangers(s3, config.bucket);
  if (others.length > 0) {
    throw new Error(`the bucket ${config.bucket} already has files that are not from Rende (${others.slice(0, 3).join(', ')}). Rende deletes everything older than ${EXPIRE_DAYS} days, so it needs a bucket of its own.`);
  }
  await tryWriting(s3, config.bucket);

  if (!backupsOnly) {
    const rules = corsRules(origin);
    try {
      await s3.send(new PutBucketCorsCommand({ Bucket: config.bucket, CORSConfiguration: { CORSRules: rules } }));
      say(`  CORS set for ${origin}`);
    } catch (error) {
      say(`  TO DO: these keys cannot set the CORS (${messageOf(error)}). Without it, no scene can be sent.`);
      say('  In the panel of your bucket, open the CORS settings and paste this:');
      say(JSON.stringify(rules, null, 2));
    }
  }

  try {
    await s3.send(
      new PutBucketLifecycleConfigurationCommand({
        Bucket: config.bucket,
        LifecycleConfiguration: {
          Rules: [{ ID: 'rende-30-dias', Status: 'Enabled', Filter: { Prefix: backupsOnly ? BACKUPS_PREFIX : '' }, Expiration: { Days: EXPIRE_DAYS }, AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 } }],
        },
      }),
    );
    say(`  files expire after ${EXPIRE_DAYS} days`);
  } catch (error) {
    say(`  TO DO: these keys cannot set the ${EXPIRE_DAYS}-day rule (${messageOf(error)}). In the panel of your bucket, make a lifecycle rule that deletes files after ${EXPIRE_DAYS} days.`);
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`  ${messageOf(error)}\n`);
  process.exitCode = 1;
});
