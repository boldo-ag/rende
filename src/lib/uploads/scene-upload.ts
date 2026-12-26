/**
 * O ENVIO DA CENA — o navegador manda o `.zip` (ou o `.c4d`) DIRETO para o R2, em partes, e no fim
 * o servidor cria o job. O desenho é o do upload de outro app nosso (`src/lib/commands/uploads.ts`,
 * 13/10/2026): o servidor só ASSINA, os bytes nunca passam pela VPS.
 *
 *   1. `startSceneUpload`      abre o multipart em `cenas/<id>/<arquivo>` e, se o navegador tirou o
 *                              preview do `.c4d`, assina o PUT do thumb (`thumbs/<id>.jpg`)
 *   2. `signSceneUploadParts`  assina as URLs das partes (o navegador faz o PUT de cada uma)
 *   3. `signSceneThumb`        o artista trocou o `.c4d` do zip: outro preview, outro PUT
 *   4. `completeSceneUpload`   fecha o multipart, confere o tamanho e CRIA O JOB em DRAFT, com a
 *                              tarefa de probe — e com o MESMO id do envio (que já está nas chaves)
 *   (`abortSceneUpload` desiste e limpa)
 *
 * QUEM: todo mundo logado manda cena; cada passo depois do primeiro é só do DONO do envio (ou de um
 * ADMIN). Cada link é de UM objeto e curto: a parte vale `PART_URL_SECONDS`, o thumb
 * `THUMB_URL_SECONDS`, com o tipo e o tamanho exatos na assinatura.
 *
 * O "complete" pode repetir à vontade (a resposta do primeiro se perdeu na rede): o envio que já
 * fechou responde o mesmo job.
 */

import { z } from 'zod';

import { requireJobCreator, requireJobManager } from '@/lib/auth/permissions';
import { parseInput, runInTx } from '@/lib/command';
import { requireUser, type Ctx } from '@/lib/ctx';
import type { JobStatus } from '@/lib/db/types';
import { ConflictError, NotFoundError, ValidationError } from '@/lib/errors';
import { newId } from '@/lib/ids';
import { UpscaleScale } from '@/lib/agent/protocol';
import { DEFAULT_PRIORITY, PRIORITY_MAX, PRIORITY_MIN } from '@/lib/auth/permissions';
import { Billing } from '@/lib/jobs/billing';
import { createJob, createUpscaleJob } from '@/lib/jobs/commands';
import { QUEUE_TX } from '@/lib/jobs/queue';
import { READABLE_SCENES } from '@/lib/recipes/schema';
import { noRecipeForScene, recipeForScene, sceneExtensionsFor, usableRecipes } from '@/lib/recipes/store';
import { extensionOf, extensionsText, isScenePath, jobNameFromScene, sceneUploadKind } from '@/lib/scenes/names';
import { MAX_PARTS, planParts, sceneKey, thumbKey } from '@/lib/storage/keys';
import type { Storage } from '@/lib/storage/s3';

/** 50 GB: o teto de outro app nosso. Uma cena com assets maior que isso é outra conversa. */
export const MAX_SCENE_BYTES = 50 * 1024 ** 3;

/** O preview do `.c4d` é um JPEG de ~500 px (dezenas de KB); 2 MiB sobra. */
export const MAX_THUMB_BYTES = 2 * 1024 * 1024;

/** O link de cada parte: o navegador assina 10 por vez, logo antes de usar, e pede outro se vencer. */
export const PART_URL_SECONDS = 1800;

/** O link do thumb: o navegador o usa logo depois de pedir. */
export const THUMB_URL_SECONDS = 600;

/** O bucket do `Ctx`, ou a frase de que ele falta (o painel sobe sem R2, e o "New job" diz isso). */
export function requireStorage(ctx: Ctx): Storage {
  if (ctx.storage === undefined) {
    throw new ConflictError('UPLOADS_OFF', 'Uploads are not configured on this server.', { hint: 'An admin has to set the S3_* variables (the R2 bucket).' });
  }
  return ctx.storage;
}

const UploadId = z.string().trim().min(1).max(64);

// ─────────────────────────────── 1. Começar ───────────────────────────────

export const StartSceneUploadInput = z.object({
  fileName: z
    .string()
    .trim()
    .min(1)
    .max(255)
    // A extensão da cena depende das receitas de quem manda (etapa 5): conferida em `startSceneUpload`.
    .refine((name) => /\.[a-z0-9]{1,10}$/iu.test(name), 'Send a .zip (the scene folder, zipped) or a scene file.'),
  sizeBytes: z.number().int().positive().max(MAX_SCENE_BYTES, 'Scenes up to 50 GB.'),
  /** O tamanho do preview que o navegador tirou do `.c4d` (nulo: a cena não tem). */
  thumbBytes: z.number().int().positive().max(MAX_THUMB_BYTES).nullable().default(null),
});
export type StartSceneUploadInput = z.input<typeof StartSceneUploadInput>;

export interface StartedSceneUpload {
  /** O id do envio — e do job que nasce no fim. */
  readonly id: string;
  readonly partBytes: number;
  readonly parts: number;
  /** O PUT do thumb (`image/jpeg`, `thumbBytes` exatos), ou `null`. */
  readonly thumbUrl: string | null;
}

function signThumb(storage: Storage, id: string, bytes: number): Promise<string> {
  return storage.signPut(thumbKey(id), { contentType: 'image/jpeg', contentLength: bytes, expiresIn: THUMB_URL_SECONDS });
}

export async function startSceneUpload(ctx: Ctx, input: unknown): Promise<StartedSceneUpload> {
  const data = parseInput(StartSceneUploadInput, input);
  requireJobCreator(ctx.user);
  const owner = requireUser(ctx);
  const storage = requireStorage(ctx);
  // As cenas que a pessoa pode mandar: as das receitas que ela usa (`.c4d`, `.blend`…), mais o zip.
  const scenes = sceneExtensionsFor(await usableRecipes(ctx));
  if (sceneUploadKind(data.fileName, scenes) === null) {
    const message = `Send a .zip (the scene folder, zipped) or a ${extensionsText(scenes)} file.`;
    throw new ValidationError(message, [{ path: 'fileName', message, code: 'invalid_scene' }]);
  }

  const id = newId(ctx.now);
  const key = sceneKey(id, data.fileName);
  const plan = planParts(data.sizeBytes);
  const contentType = sceneUploadKind(data.fileName) === 'zip' ? 'application/zip' : 'application/octet-stream';
  const { uploadId } = await storage.startMultipart(key, contentType);
  try {
    await ctx.db.sceneUpload.create({
      data: {
        id,
        ownerId: owner.id,
        fileName: data.fileName,
        sizeBytes: BigInt(data.sizeBytes),
        key,
        uploadId,
        partBytes: plan.partBytes,
        parts: plan.parts,
        thumbBytes: data.thumbBytes,
        createdAt: ctx.now,
      },
    });
  } catch (error) {
    // O multipart aberto sem linha no banco ninguém fecharia: desiste dele aqui.
    await storage.abortMultipart(key, uploadId).catch(() => undefined);
    throw error;
  }
  return { id, partBytes: plan.partBytes, parts: plan.parts, thumbUrl: data.thumbBytes === null ? null : await signThumb(storage, id, data.thumbBytes) };
}

// ─────────────────────────────── O envio de alguém ───────────────────────────────

interface UploadRow {
  readonly id: string;
  readonly ownerId: string;
  readonly fileName: string;
  readonly sizeBytes: bigint;
  readonly key: string;
  readonly uploadId: string | null;
  readonly parts: number;
  readonly thumbBytes: number | null;
  readonly status: 'UPLOADING' | 'DONE' | 'ABORTED';
  readonly jobId: string | null;
}

/** O envio, só para o dono (ou um ADMIN). O de outra pessoa é 404, como o que não existe. */
async function findUpload(ctx: Ctx, id: string): Promise<UploadRow> {
  const row = await ctx.db.sceneUpload.findUnique({
    where: { id },
    select: { id: true, ownerId: true, fileName: true, sizeBytes: true, key: true, uploadId: true, parts: true, thumbBytes: true, status: true, jobId: true },
  });
  if (row === null) throw new NotFoundError('Upload', id);
  try {
    requireJobManager(ctx.user, row);
  } catch {
    throw new NotFoundError('Upload', id);
  }
  return row;
}

function requireUploading(row: UploadRow): string {
  if (row.status !== 'UPLOADING' || row.uploadId === null) {
    throw new ConflictError('NOT_UPLOADING', row.status === 'DONE' ? 'This upload is already finished.' : 'This upload was cancelled.');
  }
  return row.uploadId;
}

// ─────────────────────────────── 2. Assinar as partes ───────────────────────────────

export const SignSceneUploadPartsInput = z.object({
  id: UploadId,
  partNumbers: z.array(z.number().int().min(1).max(MAX_PARTS)).min(1).max(100),
});

export async function signSceneUploadParts(ctx: Ctx, input: unknown): Promise<{ urls: { partNumber: number; url: string }[] }> {
  const data = parseInput(SignSceneUploadPartsInput, input);
  const storage = requireStorage(ctx);
  const row = await findUpload(ctx, data.id);
  const uploadId = requireUploading(row);
  const outside = data.partNumbers.find((part) => part > row.parts);
  if (outside !== undefined) {
    const message = `This upload has ${row.parts} parts; there is no part ${outside}.`;
    throw new ValidationError(message, [{ path: 'partNumbers', message, code: 'out_of_range' }]);
  }
  const urls = await Promise.all(data.partNumbers.map(async (partNumber) => ({ partNumber, url: await storage.signPart(row.key, uploadId, partNumber, PART_URL_SECONDS) })));
  return { urls };
}

// ─────────────────────────────── 3. Outro thumb ───────────────────────────────

export const SignSceneThumbInput = z.object({ id: UploadId, bytes: z.number().int().positive().max(MAX_THUMB_BYTES) });

/** O artista escolheu outro `.c4d` do zip: o preview muda, e o PUT do thumb é outro. */
export async function signSceneThumb(ctx: Ctx, input: unknown): Promise<{ url: string }> {
  const data = parseInput(SignSceneThumbInput, input);
  const storage = requireStorage(ctx);
  const row = await findUpload(ctx, data.id);
  requireUploading(row);
  await ctx.db.sceneUpload.update({ where: { id: row.id }, data: { thumbBytes: data.bytes } });
  return { url: await signThumb(storage, row.id, data.bytes) };
}

// ─────────────────────────────── 4. Terminar ───────────────────────────────

export const CompleteSceneUploadInput = z.object({
  id: UploadId,
  parts: z
    .array(z.object({ partNumber: z.number().int().min(1).max(MAX_PARTS), etag: z.string().min(1).max(200) }))
    .min(1)
    .max(MAX_PARTS),
  /** O `.c4d` que vale (no zip, o caminho dentro dele). */
  sceneFile: z.string().trim().min(1).max(500),
  /** O nome que o artista já deu (nulo: o do `.c4d`). */
  name: z.string().trim().min(1).max(200).nullable().default(null),
  /**
   * Marco 10: o zip é de IMAGENS, e o job é o avulso de upscale (sem probe). O navegador manda as
   * imagens da raiz do zip, a escala, a prioridade e o "para quem"; `sceneFile` não vale.
   */
  upscale: z
    .object({
      scale: UpscaleScale,
      images: z.array(z.string().trim().min(1).max(512)).min(1).max(20_000),
      priority: z.number().int().min(PRIORITY_MIN).max(PRIORITY_MAX).default(DEFAULT_PRIORITY),
      billing: Billing.nullable().default(null),
    })
    .nullable()
    .default(null),
});
export type CompleteSceneUploadInput = z.input<typeof CompleteSceneUploadInput>;

export interface CompletedSceneUpload {
  readonly id: string;
  readonly number: number;
  readonly status: JobStatus;
}

async function finishedJob(ctx: Ctx, jobId: string | null): Promise<CompletedSceneUpload> {
  if (jobId === null) throw new ConflictError('NOT_UPLOADING', 'This upload was cancelled.');
  const job = await ctx.db.job.findUniqueOrThrow({ where: { id: jobId }, select: { id: true, number: true, status: true } });
  return job;
}

/** A cena que o navegador disse: numa cena solta, ela mesma; num zip, um caminho seguro, com uma extensão que a pessoa pode mandar. */
function sceneFileOf(row: UploadRow, sceneFile: string, scenes: readonly string[]): string {
  if (sceneUploadKind(row.fileName, scenes) === 'scene') return row.fileName;
  const path = sceneFile.replace(/\\/gu, '/');
  if (!isScenePath(path, scenes)) {
    const message = `Pick the ${extensionsText(scenes)} file inside the zip.`;
    throw new ValidationError(message, [{ path: 'sceneFile', message, code: 'invalid_scene' }]);
  }
  return path;
}

export async function completeSceneUpload(ctx: Ctx, input: unknown): Promise<CompletedSceneUpload> {
  const data = parseInput(CompleteSceneUploadInput, input);
  const storage = requireStorage(ctx);
  const row = await findUpload(ctx, data.id);
  // Pedido repetido: o primeiro já fechou (a resposta se perdeu na rede). Está tudo certo.
  if (row.status === 'DONE') return finishedJob(ctx, row.jobId);
  const uploadId = requireUploading(row);
  const upscale = data.upscale;
  if (upscale !== null && sceneUploadKind(row.fileName, []) !== 'zip') {
    const message = 'An upscale job takes a .zip of images.';
    throw new ValidationError(message, [{ path: 'upscale', message, code: 'not_a_zip' }]);
  }
  // O job avulso de upscale não tem `.c4d`: a "cena" é o próprio zip.
  const choices = upscale === null ? await usableRecipes(ctx) : [];
  const sceneFile = upscale === null ? sceneFileOf(row, data.sceneFile, sceneExtensionsFor(choices)) : row.fileName;
  // A receita da cena (etapa 5): a padrão da extensão. A cena que o Rende não sabe ler (nem o C4D nem o Blender)
  // nasce com a análise feita e vazia: a pessoa digita os frames.
  const recipe = upscale === null ? recipeForScene(choices, sceneFile) : null;
  if (upscale === null && recipe === null) throw new ConflictError('RECIPE_SCENE', noRecipeForScene(sceneFile, choices));
  const readable = READABLE_SCENES.includes(extensionOf(sceneFile));

  try {
    await storage.completeMultipart(row.key, uploadId, data.parts);
  } catch (error) {
    // Dois "complete" ao mesmo tempo: o segundo encontra o multipart já fechado.
    const again = await findUpload(ctx, data.id);
    if (again.status === 'DONE') return finishedJob(ctx, again.jobId);
    throw new ConflictError('UPLOAD_INCOMPLETE', 'The bucket could not put the scene together. Upload it again.', { cause: error });
  }
  const object = await storage.head(row.key);
  if (object === null || object.sizeBytes !== Number(row.sizeBytes)) {
    await storage.remove(row.key).catch(() => undefined);
    await ctx.db.sceneUpload.update({ where: { id: row.id }, data: { status: 'ABORTED', uploadId: null, finishedAt: ctx.now } });
    throw new ConflictError('UPLOAD_INCOMPLETE', `The scene in the bucket has ${object?.sizeBytes ?? 0} bytes, not ${row.sizeBytes}. Upload it again.`);
  }
  const thumb = row.thumbBytes === null ? null : await storage.head(thumbKey(row.id));
  const withThumb = thumb !== null && thumb.sizeBytes > 0 && thumb.sizeBytes <= MAX_THUMB_BYTES;

  return runInTx(
    ctx,
    async (tx) => {
      // A trava do "complete" repetido: só um fecha o envio; o outro lê o job que ele criou.
      const claimed = await tx.db.sceneUpload.updateMany({ where: { id: row.id, status: 'UPLOADING' }, data: { status: 'DONE', uploadId: null, finishedAt: tx.now } });
      if (claimed.count === 0) return finishedJob(tx, (await findUpload(tx, row.id)).jobId);
      if (upscale !== null) {
        const created = await createUpscaleJob(
          tx,
          {
            name: data.name ?? row.fileName.replace(/\.zip$/iu, ''),
            sceneFile,
            sceneKey: row.key,
            sceneBytes: Number(row.sizeBytes),
            images: upscale.images,
            scale: upscale.scale,
            priority: upscale.priority,
            billing: upscale.billing,
          },
          { id: row.id },
        );
        await tx.db.sceneUpload.update({ where: { id: row.id }, data: { jobId: created.id } });
        return { id: created.id, number: created.number, status: created.status };
      }
      const job = await createJob(
        tx,
        { name: data.name ?? jobNameFromScene(sceneFile), sceneFile, sceneKey: row.key, sceneBytes: Number(row.sizeBytes), c4dVersion: null, ...(recipe === null ? {} : { recipe: recipe.id }) },
        { id: row.id, thumbKey: withThumb ? thumbKey(row.id) : null, ...(readable ? {} : { analysis: { probe: { ok: true }, at: tx.now } }) },
      );
      await tx.db.sceneUpload.update({ where: { id: row.id }, data: { jobId: job.id } });
      return { id: job.id, number: job.number, status: job.status };
    },
    QUEUE_TX,
  );
}

// ─────────────────────────────── Desistir ───────────────────────────────

export const AbortSceneUploadInput = z.object({ id: UploadId });

/** Desistir (ou o upload falhou de vez): aborta o multipart e apaga o thumb. O job não nasce. */
export async function abortSceneUpload(ctx: Ctx, input: unknown): Promise<void> {
  const { id } = parseInput(AbortSceneUploadInput, input);
  const storage = requireStorage(ctx);
  const row = await findUpload(ctx, id);
  const uploadId = requireUploading(row);
  await storage.abortMultipart(row.key, uploadId).catch(() => undefined);
  await storage.remove(thumbKey(row.id)).catch(() => undefined);
  await ctx.db.sceneUpload.update({ where: { id: row.id }, data: { status: 'ABORTED', uploadId: null, finishedAt: ctx.now } });
}
