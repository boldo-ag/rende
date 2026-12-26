/**
 * O UPSCALE (marco 10, notas internas): as imagens principais aumentadas em 2× ou 4× pelo
 * upscayl-bin com o Remacri, o "AI Render" da farm antiga. É um tipo de tarefa (UPSCALE), no lado de
 * render das máquinas, e só para o agente que sabe fazer (`upscale` no `claim`).
 *
 *   - JOB DE RENDER com upscale: quando o último bloco do render termina, a recontagem do job
 *     (`recountJob`) cria as tarefas de upscale sobre as imagens principais (o beauty em PNG, JPG ou
 *     WebP, na raiz; nada de EXR nem de AOVs) — na mesma transação, então o job não chega a ficar
 *     DONE no meio. As saídas vão para `upscaled/`, ao lado dos originais, que ficam.
 *     A entrega no Drive espera o upscale, porque o job só fica DONE depois dele.
 *   - JOB AVULSO (`kind = UPSCALE`): um zip de imagens. O navegador lista as imagens da raiz do zip;
 *     cada tarefa aponta para elas pelo índice (`frameStart`..`frameEnd`), e o agente as tira do zip.
 *     As saídas vão para a raiz da pasta do job.
 *
 * As tarefas vão em blocos de `UPSCALE_CHUNK` imagens: o modelo carrega uma vez por bloco, e a fila
 * continua dividindo entre as máquinas. O modelo é só o Remacri por enquanto (o time, 15/10/2026).
 */

import { z } from 'zod';

import { UPSCALE_CHUNK, UpscaleModel, UpscaleScale, type TaskUpscale } from '@/lib/agent/protocol';
import type { Ctx } from '@/lib/ctx';
import { ConflictError, ValidationError } from '@/lib/errors';
import { farmOf } from '@/lib/farm';

import { recordEvent } from './events';
import { plural } from './labels';
import { planRenderTasks } from './tasks';
import { UPSCALE_IMAGE, upscaledName, upscaleImagesOfZip } from './upscale-names';

export { UPSCALE_IMAGE, upscaledName, upscaleImagesOfZip };


/** O modelo de hoje. */
export const DEFAULT_UPSCALE_MODEL: UpscaleModel = 'remacri-4x';

/** Onde as saídas do upscale de um job de render vão: ao lado dos originais. */
export const UPSCALED_PREFIX = 'upscaled/';

/** O máximo de imagens de um job avulso. */
export const MAX_UPSCALE_IMAGES = 10_000;

/** O fator do formulário: 0 (sem upscale), 2 ou 4. */
export const UpscaleChoice = z.union([z.literal(0), z.literal(2), z.literal(4)]);
export type UpscaleChoice = z.infer<typeof UpscaleChoice>;

/** Com o upscale desligado nesta farm (`RENDE_UPSCALE`, etapa 9c), nenhum job novo o pede. */
export function requireUpscaleOn(): void {
  if (!farmOf().upscale) throw new ConflictError('UPSCALE_OFF', 'Upscale is off on this farm.', { hint: 'Whoever runs the server turns it on with RENDE_UPSCALE=on, after reading the license of the model.' });
}

/** `2× (Remacri)`, para a tela. */
export function upscaleLabel(scale: number | null): string | null {
  return scale === null ? null : `${scale}× (Remacri)`;
}

/** Uma imagem principal que entra no upscale: na raiz da pasta do job (sem `/`) e em PNG, JPG ou WebP. */
export function isUpscaleImage(name: string): boolean {
  return !name.includes('/') && UPSCALE_IMAGE.test(name);
}


interface UpscaleTaskPlan {
  readonly index: number;
  readonly frameStart: number;
  readonly frameEnd: number;
  readonly frameStep: number;
  readonly frameCount: number;
}

/** As tarefas de upscale de uma lista de frames (no avulso, os índices das imagens), a partir de `firstIndex`. */
export function planUpscaleTasks(frames: readonly number[], firstIndex: number): UpscaleTaskPlan[] {
  return planRenderTasks(frames, UPSCALE_CHUNK).map((plan, i) => ({ ...plan, index: firstIndex + i }));
}

/**
 * Um job de render com upscale acabou de terminar o último bloco (o job está travado, e `recountJob`
 * chama): cria as tarefas de upscale sobre as imagens principais. Devolve quantas nasceram (0: não havia
 * imagem em PNG, JPG ou WebP — o job fica DONE sem upscale, e a linha do tempo diz).
 */
export async function createRenderUpscaleTasks(ctx: Ctx, jobId: string, scale: number): Promise<number> {
  const outputs = await ctx.db.outputFile.findMany({ where: { jobId, frame: { not: null }, NOT: { name: { contains: '/' } } }, select: { name: true, frame: true } });
  const frames = [...new Set(outputs.filter((output) => isUpscaleImage(output.name)).map((output) => output.frame as number))].sort((a, b) => a - b);
  if (frames.length === 0) {
    await recordEvent(ctx, { jobId, kind: 'upscale.skipped', message: 'No upscale: the render has no PNG, JPG or WebP main image.' });
    return 0;
  }
  const last = await ctx.db.task.aggregate({ where: { jobId }, _max: { index: true } });
  const plans = planUpscaleTasks(frames, (last._max.index ?? 0) + 1);
  await ctx.db.task.createMany({ data: plans.map((plan) => ({ jobId, kind: 'UPSCALE' as const, ...plan })) });
  await recordEvent(ctx, { jobId, kind: 'upscale.queued', message: `Upscale ${scale}×: ${plural(frames.length, 'image')} in ${plural(plans.length, 'task')}.` });
  return plans.length;
}

/** Uma imagem de entrada, antes de assinar o link: a chave dela no R2 (job de render) ou `null` (do zip). */
export interface UpscaleInputKey {
  readonly name: string;
  readonly frame: number;
  readonly key: string | null;
}

/** O que a tarefa UPSCALE leva, antes de assinar os links (`withBucketLinks` assina fora da transação). */
export interface ClaimedUpscale extends Omit<TaskUpscale, 'inputs'> {
  readonly inputs: readonly UpscaleInputKey[];
}

/** Os frames de `start..end` de `step` em `step`. */
function framesOf(start: number, end: number, step: number): number[] {
  const frames: number[] = [];
  for (let frame = start; frame <= end; frame += Math.max(1, step)) frames.push(frame);
  return frames;
}

/**
 * As entradas de uma tarefa UPSCALE pega agora (dentro da transação do `claim`). No job de render, a
 * imagem principal de cada frame (a PNG primeiro); no avulso, as imagens do zip pelo índice.
 */
export async function upscaleOfTask(
  ctx: Ctx,
  task: { readonly frameStart: number | null; readonly frameEnd: number | null; readonly frameStep: number | null },
  job: { readonly id: string; readonly kind: 'RENDER' | 'UPSCALE'; readonly upscale: number | null; readonly upscaleModel: string | null; readonly upscaleInputs: readonly string[] },
): Promise<ClaimedUpscale> {
  const scale = UpscaleScale.parse(job.upscale);
  const model = UpscaleModel.catch(DEFAULT_UPSCALE_MODEL).parse(job.upscaleModel);
  const frames = task.frameStart === null || task.frameEnd === null ? [] : framesOf(task.frameStart, task.frameEnd, task.frameStep ?? 1);
  if (job.kind === 'UPSCALE') {
    const inputs = frames.flatMap((index) => {
      const name = job.upscaleInputs[index];
      return name === undefined ? [] : [{ name, frame: index, key: null }];
    });
    return { scale, model, outputPrefix: '', fromScene: true, inputs };
  }
  const outputs = await ctx.db.outputFile.findMany({
    where: { jobId: job.id, frame: { in: frames }, NOT: { name: { contains: '/' } } },
    select: { name: true, frame: true, key: true },
    orderBy: { name: 'asc' },
  });
  // Uma imagem por frame: a PNG primeiro (o beauty de sempre), depois a JPG e a WebP.
  const rank = (name: string): number => (/\.png$/iu.test(name) ? 0 : /\.jpe?g$/iu.test(name) ? 1 : 2);
  const best = new Map<number, (typeof outputs)[number]>();
  for (const output of outputs) {
    if (!isUpscaleImage(output.name) || output.frame === null) continue;
    const known = best.get(output.frame);
    if (known === undefined || rank(output.name) < rank(known.name)) best.set(output.frame, output);
  }
  const inputs = [...best.values()].sort((a, b) => (a.frame as number) - (b.frame as number)).map((output) => ({ name: output.name, frame: output.frame as number, key: output.key }));
  return { scale, model, outputPrefix: UPSCALED_PREFIX, fromScene: false, inputs };
}

/** As imagens que o navegador disse que o zip tem (o job avulso): na raiz, sem repetir, até o teto. */
export function checkUpscaleImages(images: readonly string[]): string[] {
  const clean = upscaleImagesOfZip(images);
  if (clean.length === 0) {
    const message = 'There is no PNG, JPG or WebP image at the top of this zip.';
    throw new ValidationError(message, [{ path: 'upscale.images', message, code: 'no_images' }]);
  }
  if (clean.length > MAX_UPSCALE_IMAGES) {
    const message = `Up to ${MAX_UPSCALE_IMAGES} images per upscale job.`;
    throw new ValidationError(message, [{ path: 'upscale.images', message, code: 'too_many' }]);
  }
  // Dois nomes que viram a mesma saída (`a.jpg` e `a.png` → `a.png`): o segundo sobrescreveria o primeiro.
  const outputs = new Set<string>();
  for (const name of clean) {
    const out = upscaledName(name).toLowerCase();
    if (outputs.has(out)) {
      const message = `Two images would become ${upscaledName(name)}: rename one of them.`;
      throw new ValidationError(message, [{ path: 'upscale.images', message, code: 'duplicate_output' }]);
    }
    outputs.add(out);
  }
  return clean;
}

/** Cria as tarefas do job avulso (o job está travado): um bloco de `UPSCALE_CHUNK` imagens por tarefa. */
export async function createStandaloneUpscaleTasks(ctx: Ctx, jobId: string, images: number, scale: number): Promise<number> {
  const plans = planUpscaleTasks(
    Array.from({ length: images }, (_, i) => i),
    1,
  );
  await ctx.db.task.createMany({ data: plans.map((plan) => ({ jobId, kind: 'UPSCALE' as const, ...plan })) });
  await recordEvent(ctx, { jobId, kind: 'upscale.queued', message: `Upscale ${scale}×: ${plural(images, 'image')} in ${plural(plans.length, 'task')}.` });
  return plans.length;
}
