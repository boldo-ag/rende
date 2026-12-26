/**
 * O BUCKET — a porta (`Storage`) e a única implementação (a API do S3).
 *
 * Copiado de outro app nosso (`src/lib/storage/s3.ts`, 13/10/2026) e enxugado para o Rende: sem o
 * `downloadTo` e o `getBytes`, com o `signPut` assinando também o TAMANHO, e as frases com o nome do
 * Rende. Desde a 0.9.0 o worker LÊ do bucket: `read` é a leitura em fluxo, a partir de um byte, que a
 * entrega no Drive usa para montar o zip sem arquivo temporário.
 *
 * Cloudflare R2 em produção (um bucket só, `rende`, com os prefixos `cenas/`, `thumbs/`, `frames/`
 * e `backups/` — `keys.ts`), o RustFS do `docker/compose.dev.yml` no Mac (porta 9100). Os dois
 * falam a mesma API do S3: é UM cliente com outro endpoint, nenhum `if (r2)` no código.
 *
 * ─────────────────── NINGUÉM ALÉM DO SERVIDOR TEM A CHAVE ───────────────────
 * O navegador e o agente recebem LINKS ASSINADOS: de curta duração, cada um para UM objeto (e o de
 * escrita, para um tamanho exato). A cena não passa pela VPS: o navegador manda as partes direto
 * para o bucket, e o agente baixa direto de lá. Consequência prática: o bucket precisa de CORS
 * liberando a origem do painel (ver README) — o agente não é navegador e não precisa.
 *
 * ─────────────────── A PORTA EXISTE PARA O TESTE ───────────────────
 * A regra recebe `Storage` pelo `Ctx` (`ctx.storage`), nunca importa este cliente — a mesma regra
 * do Prisma. O teste passa um bucket de mentira em memória (`tests/support/fake-storage.ts`).
 *
 * Este é o ÚNICO arquivo que constrói `S3Client`.
 */

import type { Readable } from 'node:stream';

import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

/** Uma parte já enviada: o S3 devolve o `ETag` no cabeçalho da resposta do PUT. */
export interface UploadedPart {
  readonly partNumber: number;
  readonly etag: string;
}

export interface SignPutOptions {
  /** O tipo que o PUT tem que mandar (entra na assinatura). */
  readonly contentType: string;
  /** O tamanho exato do corpo (entra na assinatura): o link não serve para subir outra coisa. */
  readonly contentLength: number;
  /** Segundos. */
  readonly expiresIn: number;
}

export interface SignGetOptions {
  /** Segundos. */
  readonly expiresIn: number;
  /**
   * O tipo que a RESPOSTA declara, seja qual for o que ficou gravado no objeto (a trava de outro app nosso:
   * o que alguém subiu pela URL assinada volta como imagem, e o navegador nunca o executa).
   */
  readonly contentType?: string;
  /**
   * Assina com o relógio arredondado para baixo neste passo (segundos): dentro da mesma janela a URL
   * sai IDÊNTICA, e o navegador reusa a imagem do cache em vez de baixá-la a cada atualização da
   * tela. O `expiresIn` conta do início da janela — dê folga (`expiresIn` ≥ 2 × `stableFor`).
   */
  readonly stableFor?: number;
  /** Baixar com este nome (`Content-Disposition: attachment`), em vez de abrir no navegador. */
  readonly downloadAs?: string;
}

/** O que o bucket sabe de um objeto. */
export interface ObjectInfo {
  readonly sizeBytes: number;
  readonly contentType: string | null;
}

/** Um objeto lido em fluxo, a partir de um byte. */
export interface ObjectRead {
  /** Os bytes, de `start` até o fim, em pedaços (o fluxo da resposta: nada fica inteiro na memória). */
  readonly body: AsyncIterable<Uint8Array>;
  /** O tamanho do objeto INTEIRO (do `Content-Range`), para conferir com o que o banco diz. */
  readonly totalBytes: number;
}

export interface ReadOptions {
  /** O primeiro byte (o `Range: bytes=<start>-`). Padrão: 0. */
  readonly start?: number;
  readonly signal?: AbortSignal;
}

/** O objeto não está no bucket (a regra de 30 dias o apagou, ou ele nunca subiu). */
export class MissingObjectError extends Error {
  override readonly name = 'MissingObjectError';
  readonly key: string;

  constructor(key: string) {
    super(`${key} is not in the bucket.`);
    this.key = key;
  }
}

/**
 * O erro é "o objeto não está no bucket"? Pelo NOME também, não só pelo `instanceof` (16/10/2026): no
 * Next, a rota e o bucket do processo (`server.ts`) podem carregar este arquivo em módulos diferentes, e
 * a classe de um não é a do outro — a miniatura do frame dava 500 em vez de fazer a imagem.
 */
export function isMissingObject(error: unknown): boolean {
  return error instanceof MissingObjectError || (error instanceof Error && error.name === 'MissingObjectError');
}

/** O total do `Content-Range: bytes 10-99/100`, ou `null`. */
export function contentRangeTotal(header: string | undefined): number | null {
  const match = header === undefined ? null : /\/(\d+)\s*$/u.exec(header);
  return match === null ? null : Number(match[1]);
}

export interface Storage {
  readonly bucket: string;
  startMultipart(key: string, contentType: string): Promise<{ uploadId: string }>;
  signPart(key: string, uploadId: string, partNumber: number, expiresIn: number): Promise<string>;
  completeMultipart(key: string, uploadId: string, parts: readonly UploadedPart[]): Promise<void>;
  abortMultipart(key: string, uploadId: string): Promise<void>;
  /** Um PUT de uma vez (o thumb, um frame), com o tipo e o tamanho na assinatura. */
  signPut(key: string, options: SignPutOptions): Promise<string>;
  signGet(key: string, options: SignGetOptions): Promise<string>;
  /** Tamanho e tipo do objeto, ou `null` se ele não existe (o upload não chegou). */
  head(key: string): Promise<ObjectInfo | null>;
  /** Leitura em fluxo do lado do servidor (a entrega no Drive, pelo worker). */
  read(key: string, options?: ReadOptions): Promise<ObjectRead>;
  /** Escrita do lado do servidor (o backup do banco, pelo worker). */
  put(key: string, body: Uint8Array | Readable, contentType: string, contentLength: number): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface StorageConfig {
  readonly endpoint: string;
  readonly region: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  /** O RustFS quer `true` (`http://host/bucket/key`); o R2 aceita os dois. */
  readonly forcePathStyle: boolean;
}

/** As variáveis, com os MESMOS nomes de outro app nosso. */
export const STORAGE_ENV = ['S3_ENDPOINT', 'S3_REGION', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'S3_FORCE_PATH_STYLE'] as const;

/** Lê o ambiente. Erro explícito por variável: "não sobe" sem dizer o quê é uma hora perdida. */
export function storageConfigFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): StorageConfig {
  const need = (name: string): string => {
    const value = env[name];
    if (value === undefined || value.trim() === '') throw new Error(`${name} is not set. Rende needs it to reach the R2 bucket (see .env.example).`);
    return value.trim();
  };
  return {
    endpoint: need('S3_ENDPOINT'),
    region: env['S3_REGION']?.trim() || 'auto',
    bucket: need('S3_BUCKET'),
    accessKeyId: need('S3_ACCESS_KEY_ID'),
    secretAccessKey: need('S3_SECRET_ACCESS_KEY'),
    forcePathStyle: env['S3_FORCE_PATH_STYLE']?.trim() === 'true',
  };
}

/**
 * O bucket do BACKUP DO BANCO (etapa 9b): as mesmas variáveis com `BACKUP_` na frente. Sem `BACKUP_S3_BUCKET`, é o
 * bucket da farm. Existe para quem guarda as cenas no próprio servidor: ali, o backup morreria junto com o disco.
 */
export function backupStorageConfigFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): StorageConfig {
  if ((env['BACKUP_S3_BUCKET'] ?? '').trim() === '') return storageConfigFromEnv(env);
  return storageConfigFromEnv(Object.fromEntries(STORAGE_ENV.map((name) => [name, env[`BACKUP_${name}`]])));
}

/**
 * `WHEN_REQUIRED` nos dois checksums, e sem isto o upload pelo navegador quebra (o achado de outro app nosso,
 * 09/10/2026): desde a 3.729 o SDK põe um CRC32 em toda requisição — inclusive na URL ASSINADA de
 * uma parte, calculado sobre um corpo VAZIO. O navegador manda a parte de verdade, o checksum não
 * bate e o bucket responde 400. O R2 tem o mesmo comportamento documentado.
 */
export function s3Client(config: StorageConfig): S3Client {
  return new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    forcePathStyle: config.forcePathStyle,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
}

/** A data da assinatura arredondada para baixo no passo (a URL estável do `stableFor`). */
export function stableSigningDate(now: number, stepSeconds: number): Date {
  const step = stepSeconds * 1000;
  return new Date(Math.floor(now / step) * step);
}

export function createS3Storage(config: StorageConfig): Storage {
  const s3 = s3Client(config);
  const Bucket = config.bucket;

  return {
    bucket: Bucket,

    async startMultipart(key, contentType) {
      const out = await s3.send(new CreateMultipartUploadCommand({ Bucket, Key: key, ContentType: contentType }));
      if (out.UploadId === undefined) throw new Error('The bucket did not return an upload id.');
      return { uploadId: out.UploadId };
    },

    signPart(key, uploadId, partNumber, expiresIn) {
      return getSignedUrl(s3, new UploadPartCommand({ Bucket, Key: key, UploadId: uploadId, PartNumber: partNumber }), { expiresIn });
    },

    async completeMultipart(key, uploadId, parts) {
      const sorted = [...parts].sort((a, b) => a.partNumber - b.partNumber);
      await s3.send(
        new CompleteMultipartUploadCommand({
          Bucket,
          Key: key,
          UploadId: uploadId,
          MultipartUpload: { Parts: sorted.map((part) => ({ PartNumber: part.partNumber, ETag: part.etag })) },
        }),
      );
    },

    async abortMultipart(key, uploadId) {
      await s3.send(new AbortMultipartUploadCommand({ Bucket, Key: key, UploadId: uploadId }));
    },

    signPut(key, options) {
      return getSignedUrl(s3, new PutObjectCommand({ Bucket, Key: key, ContentType: options.contentType, ContentLength: options.contentLength }), {
        expiresIn: options.expiresIn,
        // O tipo e o tamanho entram na assinatura: o PUT tem que mandar exatamente estes.
        signableHeaders: new Set(['content-type', 'content-length']),
      });
    },

    signGet(key, options) {
      const disposition = options.downloadAs === undefined ? {} : { ResponseContentDisposition: `attachment; filename="${options.downloadAs.replace(/["\\\r\n]/gu, '_')}"` };
      return getSignedUrl(s3, new GetObjectCommand({ Bucket, Key: key, ...(options.contentType === undefined ? {} : { ResponseContentType: options.contentType }), ...disposition }), {
        expiresIn: options.expiresIn,
        ...(options.stableFor === undefined ? {} : { signingDate: stableSigningDate(Date.now(), options.stableFor) }),
      });
    },

    async head(key) {
      try {
        const out = await s3.send(new HeadObjectCommand({ Bucket, Key: key }));
        return { sizeBytes: out.ContentLength ?? 0, contentType: out.ContentType ?? null };
      } catch (error) {
        if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return null;
        throw error;
      }
    },

    async read(key, options = {}) {
      const start = options.start ?? 0;
      try {
        const out = await s3.send(new GetObjectCommand({ Bucket, Key: key, ...(start > 0 ? { Range: `bytes=${start}-` } : {}) }), options.signal === undefined ? {} : { abortSignal: options.signal });
        if (out.Body === undefined) throw new Error(`The bucket answered ${key} without a body.`);
        const totalBytes = contentRangeTotal(out.ContentRange) ?? start + (out.ContentLength ?? 0);
        // No Node, o corpo é o fluxo da resposta HTTP (um `Readable`): iterável, pedaço a pedaço.
        return { body: out.Body as unknown as AsyncIterable<Uint8Array>, totalBytes };
      } catch (error) {
        const failure = error as { name?: string; $metadata?: { httpStatusCode?: number } };
        if (failure.name === 'NoSuchKey' || failure.$metadata?.httpStatusCode === 404) throw new MissingObjectError(key);
        throw error;
      }
    },

    async put(key, body, contentType, contentLength) {
      await s3.send(new PutObjectCommand({ Bucket, Key: key, Body: body, ContentType: contentType, ContentLength: contentLength }));
    },

    async remove(key) {
      await s3.send(new DeleteObjectCommand({ Bucket, Key: key }));
    },
  };
}
