/**
 * BAIXAR OS FRAMES QUE JÁ SAÍRAM (marco 8) — "Download rendered frames": tudo o que o job já tem no R2
 * (a imagem principal e os AOVs), num zip montado ENQUANTO baixa, com o mesmo escritor da entrega no
 * Drive (`src/lib/delivery/zip.ts`, sem compressão). Nada fica guardado no servidor, então não há zip
 * para apagar depois. O tamanho é sabido antes do primeiro byte: o navegador mostra o progresso. Quem
 * pode: quem vê o job (15/10/2026: o download é de todos do time), como o "Download
 * scene"; o job pessoal de um locador só ele e o admin veem.
 */

import { z } from 'zod';

import { canSeeJob } from '@/lib/auth/permissions';
import { parseInput } from '@/lib/command';
import { requireUser, type Ctx } from '@/lib/ctx';
import { openFromStorage } from '@/lib/delivery/deliver';
import { zipFileName } from '@/lib/delivery/naming';
import { planZip, ZipReader, type ZipSource } from '@/lib/delivery/zip';
import { ConflictError, NotFoundError } from '@/lib/errors';

/** De quanto em quanto o zip sai para o navegador. */
const CHUNK_BYTES = 1024 * 1024;

const FramesZipInput = z.object({ number: z.coerce.number().int().positive().max(2_147_483_647) });

export interface FramesZip {
  readonly fileName: string;
  readonly bytes: number;
  readonly body: ReadableStream<Uint8Array>;
}

/** O zip dos frames que o job já tem no R2, em fluxo. */
export async function renderedFramesZip(ctx: Ctx, input: unknown, signal?: AbortSignal): Promise<FramesZip> {
  const { number } = parseInput(FramesZipInput, input);
  const viewer = requireUser(ctx);
  const job = await ctx.db.job.findUnique({
    where: { number, deletedAt: null },
    select: { name: true, number: true, status: true, ownerId: true, billing: true, outputs: { where: { key: { not: null } }, select: { name: true, key: true, bytes: true, createdAt: true } } },
  });
  if (job === null || !canSeeJob(viewer, job)) throw new NotFoundError('Job', `#${number}`, { hint: 'Check the job number in the Jobs list.' });
  if (ctx.storage === undefined) throw new ConflictError('NO_STORAGE', 'The farm storage is not configured on this server.');
  if (job.outputs.length === 0) throw new ConflictError('NO_FRAMES_YET', `Job #${number} has no rendered frame yet.`);
  // A ordem é a dos caminhos, byte a byte: o mesmo zip, toda vez (como a entrega).
  const sources: ZipSource[] = job.outputs
    .map((output) => ({ name: output.name.replace(/\\/gu, '/'), key: output.key as string, size: Number(output.bytes), modified: output.createdAt }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const plan = planZip(sources);
  const reader = new ZipReader(plan, openFromStorage(ctx.storage, signal));
  const done = job.status === 'DONE';
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const chunk = new Uint8Array(CHUNK_BYTES);
      const n = await reader.fill(chunk);
      if (n > 0) controller.enqueue(chunk.subarray(0, n));
      if (reader.done) {
        await reader.close();
        controller.close();
      }
    },
    async cancel() {
      await reader.close();
    },
  });
  const base = zipFileName(job.name, job.number);
  return { fileName: done ? base : base.replace(/_renders\.zip$/u, '_frames-so-far.zip'), bytes: plan.totalBytes, body };
}
