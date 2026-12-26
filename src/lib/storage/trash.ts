/**
 * A LIXEIRA DO R2 (marco 6) — o que um job apagado deixou para trás (`deleteJob`, em
 * `src/lib/jobs/commands.ts`): os frames, e a cena e o thumb que nenhum outro job usava. O worker
 * esvazia aos poucos, a cada volta (`worker/index.ts`), e tira a linha de cada objeto que saiu. Se
 * o R2 falhar, a linha fica e a volta seguinte tenta de novo; o que nunca sair, a regra de 30 dias do
 * bucket leva.
 *
 * A cena e o thumb são conferidos de novo antes de sair: um "Render again" que nasceu no meio do
 * apagar (de outro job com a mesma cena) passa a usar a chave, e ela fica.
 */

import type { Ctx } from '@/lib/ctx';

import { SCENES_PREFIX, THUMBS_PREFIX } from './keys';
import type { Storage } from './s3';

/** Quantos objetos por volta, e quantos ao mesmo tempo. */
export const TRASH_BATCH = 200;
const PARALLEL = 8;

export interface TrashRound {
  readonly removed: number;
  /** Cena ou thumb que voltou a ser usado: a linha sai, o objeto fica. */
  readonly kept: number;
  readonly failed: number;
  /** O primeiro erro do R2 da volta, para o log. */
  readonly error: string | null;
}

export async function emptyTrash(ctx: Ctx, storage: Storage, batch = TRASH_BATCH): Promise<TrashRound> {
  const rows = await ctx.db.storageTrash.findMany({ orderBy: { createdAt: 'asc' }, take: batch, select: { key: true } });
  if (rows.length === 0) return { removed: 0, kept: 0, failed: 0, error: null };

  const shared = rows.filter((row) => row.key.startsWith(SCENES_PREFIX) || row.key.startsWith(THUMBS_PREFIX)).map((row) => row.key);
  const inUse = new Set<string>();
  if (shared.length > 0) {
    // Só os jobs vivos seguram a chave: o apagado (14/10/2026) fica no banco, mas não usa mais a cena.
    const jobs = await ctx.db.job.findMany({ where: { deletedAt: null, OR: [{ sceneKey: { in: shared } }, { thumbKey: { in: shared } }] }, select: { sceneKey: true, thumbKey: true } });
    for (const job of jobs) {
      if (job.sceneKey !== null) inUse.add(job.sceneKey);
      if (job.thumbKey !== null) inUse.add(job.thumbKey);
    }
  }

  const done: string[] = [];
  let failed = 0;
  let error: string | null = null;
  const queue = rows.map((row) => row.key);
  async function next(): Promise<void> {
    for (let key = queue.shift(); key !== undefined; key = queue.shift()) {
      if (inUse.has(key)) {
        done.push(key);
        continue;
      }
      try {
        await storage.remove(key);
        done.push(key);
      } catch (caught) {
        failed += 1;
        error ??= caught instanceof Error ? caught.message : String(caught);
      }
    }
  }
  await Promise.all(Array.from({ length: PARALLEL }, next));

  if (done.length > 0) await ctx.db.storageTrash.deleteMany({ where: { key: { in: done } } });
  const kept = done.filter((key) => inUse.has(key)).length;
  return { removed: done.length - kept, kept, failed, error };
}
