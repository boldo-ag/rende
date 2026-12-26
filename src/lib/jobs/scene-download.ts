/**
 * BAIXAR A CENA QUE SUBIU (15/10/2026) — o `.zip` (ou o `.c4d`) como chegou ao R2, por um link
 * assinado de 1 hora que já baixa com o nome do arquivo. Para mandar a cena para outra farm,
 * ou pegá-la de volta sem procurar no Drive de ninguém. Quem vê o job baixa (o time inteiro já
 * vê a fila; o job pessoal de um locador só ele e o admin veem, `canSeeJob`). A cena some do R2 em 30
 * dias (a regra do bucket): depois disso, a frase diz.
 */

import { z } from 'zod';

import { canSeeJob } from '@/lib/auth/permissions';
import { parseInput } from '@/lib/command';
import { requireUser, type Ctx } from '@/lib/ctx';
import { ConflictError, NotFoundError } from '@/lib/errors';
import { SCENES_PREFIX } from '@/lib/storage/keys';

/** Quanto tempo o link vale (segundos). */
export const SCENE_LINK_SECONDS = 3600;

const SceneDownloadInput = z.object({ number: z.coerce.number().int().positive().max(2_147_483_647) });

/** A cena está no R2 (`cenas/…`), e não num `file:` de dev. */
export function hasBucketScene(sceneKey: string | null): sceneKey is string {
  return sceneKey !== null && sceneKey.startsWith(SCENES_PREFIX);
}

/** O link assinado para baixar a cena do job. */
export async function sceneDownloadUrl(ctx: Ctx, input: unknown): Promise<string> {
  const { number } = parseInput(SceneDownloadInput, input);
  const viewer = requireUser(ctx);
  const job = await ctx.db.job.findUnique({ where: { number, deletedAt: null }, select: { ownerId: true, billing: true, sceneKey: true } });
  if (job === null || !canSeeJob(viewer, job)) throw new NotFoundError('Job', `#${number}`, { hint: 'Check the job number in the Jobs list.' });
  if (ctx.storage === undefined || !hasBucketScene(job.sceneKey)) throw new ConflictError('NO_SCENE', `Job #${number} has no scene in the farm storage.`);
  if ((await ctx.storage.head(job.sceneKey)) === null) {
    throw new ConflictError('SCENE_GONE', `The scene of job #${number} is no longer in the farm storage (scenes are kept for 30 days).`);
  }
  return ctx.storage.signGet(job.sceneKey, { expiresIn: SCENE_LINK_SECONDS, downloadAs: job.sceneKey.split('/').pop() ?? 'scene.zip' });
}
