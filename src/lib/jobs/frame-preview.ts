/**
 * A MINIATURA DE UM FRAME (16/10/2026) — o card de 164 px da página do job baixava o PNG inteiro do render
 * (2 a 8 MB; com 48 cards, de 100 a 400 MB por página), e baixava de novo a cada 5 min, quando o link
 * assinado trocava. A página parecia lenta. O servidor estava folgado; quem penava era o
 * navegador.
 *
 * Agora o card mostra uma miniatura WebP de 480 px (uns 20 KB), feita na primeira vez que alguém pede e
 * guardada no R2 (`previews/job-<n>/<id da saída>.webp`, `previewKey`). O link é do painel e não vence
 * (`/api/jobs/25/previews/<id>`, `previewPath` em `src/lib/storage/links.ts`): o id é de UM arquivo, que nunca muda, então o navegador guarda a
 * miniatura de vez (`immutable`). O visor (← →) continua abrindo o PNG inteiro, pelo link assinado.
 *
 * Quem pode: quem vê as imagens do job (o dono e o admin, como o link do PNG em `getJobDetail`).
 *
 * Duas miniaturas por vez neste processo (`withSlot`): um PNG 4K de 16 bits passa de 60 MB aberto na
 * memória, e uma página com 48 frames novos pediria as 48 juntas.
 */

import sharp from 'sharp';
import { z } from 'zod';

import { canManageJob } from '@/lib/auth/permissions';
import { parseInput } from '@/lib/command';
import { requireUser, type Ctx } from '@/lib/ctx';
import { ConflictError, NotFoundError } from '@/lib/errors';
import { isBrowserImage, previewKey } from '@/lib/storage/keys';
import { isMissingObject, type Storage } from '@/lib/storage/s3';

/** A largura da miniatura: o card tem 164 px (205 com a fonte da tela), e a tela pode ter 2× de densidade. */
export const PREVIEW_WIDTH = 480;

/** Quantas miniaturas este processo faz ao mesmo tempo. */
const PREVIEWS_AT_ONCE = 2;

/** O frame maior que isto não vira miniatura (o card mostra o nome, como o EXR). */
const MAX_SOURCE_BYTES = 200 * 1024 * 1024;

/** 16K × 16K: o limite de pixels de uma imagem aberta. */
const MAX_SOURCE_PIXELS = 16_384 * 16_384;

const PreviewInput = z.object({
  number: z.coerce.number().int().positive().max(2_147_483_647),
  output: z.string().regex(/^[a-z0-9]{8,64}$/u),
});

/** A miniatura de uma saída do job, em WebP. Faz e guarda na primeira vez; depois só lê do R2. */
export async function framePreview(ctx: Ctx, input: unknown): Promise<Uint8Array> {
  const { number, output } = parseInput(PreviewInput, input);
  const viewer = requireUser(ctx);
  const job = await ctx.db.job.findUnique({ where: { number, deletedAt: null }, select: { id: true, ownerId: true } });
  if (job === null || !canManageJob(viewer, job)) throw new NotFoundError('Job', `#${number}`);
  const file = await ctx.db.outputFile.findFirst({ where: { id: output, jobId: job.id }, select: { name: true, key: true, bytes: true } });
  if (file === null || file.key === null || !isBrowserImage(file.name)) throw new NotFoundError('Frame', output);
  if (ctx.storage === undefined) throw new ConflictError('NO_STORAGE', 'The farm storage is not configured on this server.');
  const storage = ctx.storage;

  const key = previewKey(number, output);
  const kept = await readAll(storage, key).catch((error: unknown) => {
    if (isMissingObject(error)) return null;
    throw error;
  });
  if (kept !== null) return kept;

  if (Number(file.bytes) > MAX_SOURCE_BYTES) throw new ConflictError('FRAME_TOO_BIG', `${file.name} is too big for a preview.`);
  const sourceKey = file.key;
  const preview = await withSlot(async () => {
    const source = await readAll(storage, sourceKey).catch((error: unknown) => {
      // A regra de 30 dias do R2 já levou o frame.
      if (isMissingObject(error)) throw new NotFoundError('Frame', output);
      throw error;
    });
    return makePreview(source);
  });
  await storage.put(key, preview, 'image/webp', preview.byteLength);
  return preview;
}

/** PNG ou JPEG → WebP de `PREVIEW_WIDTH` de largura (nunca maior que o original). */
export async function makePreview(source: Uint8Array): Promise<Uint8Array> {
  const out = await sharp(source, { limitInputPixels: MAX_SOURCE_PIXELS }).resize({ width: PREVIEW_WIDTH, withoutEnlargement: true }).webp({ quality: 72 }).toBuffer();
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}

async function readAll(storage: Storage, key: string): Promise<Uint8Array> {
  const { body } = await storage.read(key);
  const chunks: Uint8Array[] = [];
  for await (const chunk of body) chunks.push(chunk);
  return Buffer.concat(chunks);
}

// ─────────────────────────── Duas por vez ───────────────────────────

let running = 0;
const waiting: Array<() => void> = [];

/** Roda `work` quando há vaga. Quem termina passa a vaga direto para o próximo da fila. */
async function withSlot<T>(work: () => Promise<T>): Promise<T> {
  if (running < PREVIEWS_AT_ONCE) running += 1;
  else await new Promise<void>((resolve) => waiting.push(resolve));
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next === undefined) running -= 1;
    else next();
  }
}
