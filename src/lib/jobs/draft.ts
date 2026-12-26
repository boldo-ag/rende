/**
 * O RASCUNHO — o job que nasceu do envio (DRAFT, com a tarefa de probe) e o formulário que o manda
 * para a farm ("Render"). As regras do formulário são as de `draft-rules.ts`, as mesmas que o
 * navegador usa; aqui elas são conferidas de novo, com o job travado.
 *
 *   `getJobDraft`  o que a tela de envio mostra: o probe (andando, lido, falhou), os frames de cada
 *                  take, a resolução, as texturas faltando e o bloqueio. A tela pede de novo a cada
 *                  2 s enquanto o probe anda.
 *   `sendDraft`    grava o formulário e manda (`submitLocked`, o mesmo do "Send to farm" do marco 2),
 *                  numa transação só.
 *
 * Só o DONO do job (ou um ADMIN) lê o rascunho e o manda — inclusive o thumb, que é um link do R2.
 */

import { z } from 'zod';

import { ProbeResult } from '@/lib/agent/protocol';
import { RecipeId } from '@/lib/recipes/schema';
import { READABLE_SCENES } from '@/lib/recipes/schema';
import { chooseRecipe, sceneExtensionsFor, usableRecipes, type RecipeChoice } from '@/lib/recipes/store';
import { extensionOf } from '@/lib/scenes/names';
import { plannerChoices } from '@/lib/planner/projects';
import { canManageJob, PRIORITY_MAX, PRIORITY_MIN, priorityCeiling, requireJobManager, requirePriorityAllowed } from '@/lib/auth/permissions';
import { parseInput, runInTx } from '@/lib/command';
import { requireUser, type Ctx } from '@/lib/ctx';
import type { JobStatus, Prisma } from '@/lib/db/types';
import { ConflictError, NotFoundError, ValidationError } from '@/lib/errors';
import { formatFrames, parseFrames } from '@/lib/frames';
import { jobFolderName } from '@/lib/delivery/naming';
import { imageUrl } from '@/lib/storage/links';

import { Billing, billingChoiceFor, resolveBilling, type BillingChoice } from './billing';
import { createJob, requireSceneNotBlocked, submitLocked } from './commands';
import { WAIT_FOR_ANALYSIS } from './draft-rules';
import type { ProbeState } from './draft-rules';
import { probeFrameRange, summarizeProbe, type MissingTexture } from './probe';
import type { JobDetail } from './read';
import { lockJob, QUEUE_TX } from './queue';
import { requireAction } from './status';
import { DEFAULT_CHUNK_SIZE, frameRangeLabel, MAX_CHUNK_SIZE, planRenderTasks } from './tasks';
import { DEFAULT_UPSCALE_MODEL, requireUpscaleOn, UpscaleChoice } from './upscale';

const JobNumber = z.coerce.number().int().positive().max(2_147_483_647);

// ─────────────────────────────── A leitura ───────────────────────────────

export interface DraftTake {
  readonly name: string;
  readonly current: boolean;
  /** Os frames deste take (`1-240`), ou `null` quando a faixa não se lê. */
  readonly frames: string | null;
}

export interface DraftView {
  readonly number: number;
  readonly name: string;
  readonly status: JobStatus;
  /** Já saiu do rascunho (alguém mandou, cancelou, ou o probe falhou de vez). */
  readonly sent: boolean;
  readonly sceneFile: string;
  /** O preview do `.c4d` no R2 (link de leitura curto), ou `null`. */
  readonly thumbUrl: string | null;
  readonly probe: ProbeState;
  /** O erro da última tentativa do probe (falhou de vez, ou vai tentar de novo). */
  readonly probeError: string | null;
  /** A resolução da cena (`1920 × 1080`). */
  readonly resolution: string | null;
  /** Os frames da cena no take atual (o padrão do formulário). */
  readonly sceneFrames: string | null;
  readonly takes: readonly DraftTake[];
  readonly missingTextures: readonly MissingTexture[];
  /** A frase do bloqueio, ou `null`. */
  readonly blocked: string | null;
  /** A cena está em "Current Frame" (o frame da régua): com os frames da cena, sai só ele (aviso). */
  readonly currentFrame: number | null;
  readonly c4dVersion: string | null;
  /** O teto de prioridade de quem olha (ARTIST até 75). */
  readonly priorityCeiling: number;
  /** Para quem o job pode ser (marco 7, pelo DONO do rascunho): `choose` mostra "For: Acme / Me". */
  readonly billingChoice: BillingChoice;
  /** O projeto do Planner (marco 12): o que o Rende sugeriu pelo nome, e a lista para trocar. */
  readonly planner: JobDetail['planner'];
  /**
   * Os renderizadores que quem olha pode usar (21/12/2026), o Redshift primeiro. Com mais de um, o formulário
   * mostra o seletor "Renderer".
   */
  readonly renderers: readonly RecipeChoice[];
  /** A receita do rascunho (a padrão da cena, etapa 5): o valor inicial do seletor. */
  readonly recipe: string;
  /** O Rende lê esta cena (o `.c4d`, o `.blend`): sem a leitura, a pessoa digita os frames. */
  readonly readsScene: boolean;
}

function probeState(task: { readonly status: string } | undefined, probeAt: Date | null): ProbeState {
  if (probeAt !== null) return 'done';
  if (task === undefined) return 'waiting';
  if (task.status === 'FAILED') return 'failed';
  return task.status === 'RUNNING' ? 'reading' : 'waiting';
}

function takeFrames(probe: ProbeResult, take: string): string | null {
  try {
    const range = probeFrameRange(probe, take);
    return frameRangeLabel(range.inicio, range.fim, range.passo);
  } catch {
    return null;
  }
}

/** O rascunho pelo número, para o dono ou um ADMIN; `null` para o resto (a tela dá 404). */
export async function getJobDraft(ctx: Ctx, input: unknown): Promise<DraftView | null> {
  const viewer = requireUser(ctx);
  const parsed = z.object({ number: JobNumber }).safeParse(input);
  if (!parsed.success) return null;
  const job = await ctx.db.job.findUnique({
    where: { number: parsed.data.number, deletedAt: null },
    select: {
      number: true,
      name: true,
      ownerId: true,
      owner: { select: { id: true, role: true } },
      status: true,
      sceneFile: true,
      thumbKey: true,
      probe: true,
      probeAt: true,
      tasks: { where: { kind: 'PROBE' }, select: { status: true, lastError: true } },
      plannerProject: true,
      recipeId: true,
    },
  });
  if (job === null || !canManageJob(viewer, job)) return null;
  // Só as receitas que renderizam esta cena (etapa 5): o Blender não aparece num `.c4d`.
  const ext = extensionOf(job.sceneFile);
  const renderers = (await usableRecipes(ctx)).filter((choice) => choice.scene.includes(ext));
  const choices = await plannerChoices(ctx);
  const project = choices.find((choice) => choice.code === job.plannerProject);
  const probeTask = job.tasks[0];
  const summary = summarizeProbe(job.probe, null);
  const probe = ProbeResult.safeParse(job.probe);
  return {
    number: job.number,
    name: job.name,
    status: job.status,
    sent: job.status !== 'DRAFT',
    sceneFile: job.sceneFile,
    thumbUrl: await imageUrl(ctx.storage, job.thumbKey),
    probe: probeState(probeTask, job.probeAt),
    probeError: probeTask?.lastError ?? null,
    resolution: summary?.resolution ?? null,
    sceneFrames: summary?.sceneFrames ?? null,
    takes: probe.success ? (summary?.takes ?? []).map((take) => ({ ...take, frames: takeFrames(probe.data, take.name) })) : [],
    missingTextures: summary?.missingTextures ?? [],
    blocked: summary?.blocked ?? null,
    currentFrame: summary?.currentFrame ?? null,
    c4dVersion: summary?.c4dVersion ?? null,
    priorityCeiling: priorityCeiling(viewer.role),
    billingChoice: await billingChoiceFor(ctx, job.owner),
    planner: { code: job.plannerProject, name: project?.name ?? null, deadline: null, choices: choices.length === 0 ? null : choices.map((choice) => ({ code: choice.code, name: choice.name })) },
    renderers,
    recipe: job.recipeId,
    readsScene: READABLE_SCENES.includes(ext),
  };
}

// ─────────────────────────────── Mandar ───────────────────────────────

export const SendDraftInput = z.object({
  number: JobNumber,
  name: z.string().trim().min(1, 'Give the job a name.').max(200),
  /** Os frames digitados (`1-100`). Nulo ou vazio: os da cena (do take escolhido). */
  frames: z.string().max(10_000).nullable().default(null),
  /** O take. Nulo: o take atual da cena. */
  take: z.string().trim().min(1).max(200).nullable().default(null),
  /**
   * Vários takes de uma vez (22/10/2026): um job por take, os frames de cada um (ou os digitados, iguais para
   * todos), o nome com o take no fim e a mesma pasta no Drive. Um só (ou nenhum): vale o `take`.
   */
  takes: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
  /** Frames por tarefa: a tela não manda mais (16/10/2026), e vale o padrão (1). */
  chunkSize: z.number().int().min(1).max(MAX_CHUNK_SIZE).default(DEFAULT_CHUNK_SIZE),
  priority: z.number().int().min(PRIORITY_MIN).max(PRIORITY_MAX),
  deadline: z.iso.datetime({ offset: true }).nullable().default(null),
  /** Para quem (marco 7). Quem tem máquina e é da empresa TEM que escolher; os outros, o padrão deles. */
  billing: Billing.nullable().default(null),
  /** Marco 10: o upscale depois do render — 0 (sem), 2 ou 4. O formulário de antes não manda: 0. */
  upscale: UpscaleChoice.default(0),
  /** O renderizador (21/12/2026), o id da receita. O formulário de antes não manda: o Redshift. */
  recipe: RecipeId.optional(),
});
export type SendDraftInput = z.input<typeof SendDraftInput>;

function invalid(path: string, message: string): ValidationError {
  return new ValidationError(message, [{ path, message, code: 'invalid' }]);
}

/** Grava o formulário no rascunho e manda para a farm. Dono ou ADMIN; só um DRAFT. */
export async function sendDraft(ctx: Ctx, input: unknown): Promise<{ readonly number: number; readonly status: JobStatus; readonly jobs: readonly number[] }> {
  const data = parseInput(SendDraftInput, input);
  const takes: (string | null)[] = data.takes === undefined || data.takes.length === 0 ? [data.take] : [...new Set(data.takes)];
  const together = takes.length > 1;
  const found = await ctx.db.job.findUnique({ where: { number: data.number, deletedAt: null }, select: { id: true, ownerId: true, sceneFile: true, recipeId: true, owner: { select: { id: true, role: true } } } });
  if (found === null) throw new NotFoundError('Job', `#${data.number}`, { hint: 'Check the job number in the Jobs list.' });
  requireJobManager(ctx.user, found);
  requirePriorityAllowed(ctx.user, data.priority);
  if (data.upscale !== 0) requireUpscaleOn();
  // Sem a escolha, a receita com que o rascunho nasceu (a da cena, etapa 5).
  const recipeId = data.recipe ?? found.recipeId;
  const recipe = await chooseRecipe(ctx, recipeId, found.sceneFile);
  const billing = resolveBilling(await billingChoiceFor(ctx, found.owner), data.billing, true);
  const typed = data.frames === null || data.frames.trim() === '' ? null : parseFrames(data.frames);
  // Um job que não sabe se cortar não sai.
  if (typed !== null) planRenderTasks(typed, data.chunkSize);

  const folder = together ? jobFolderName(data.name, data.number) : null;
  const nameOf = (take: string | null): string => (together && take !== null ? `${data.name} · ${take}` : data.name);
  const sent = await runInTx(
    ctx,
    async (tx) => {
      const status = await lockJob(tx, found.id);
      requireAction('submit', { status, failedTasks: 0 });
      const job = await tx.db.job.findUniqueOrThrow({ where: { id: found.id }, select: { probe: true, probeAt: true } });
      const fields = {
        name: nameOf(takes[0] ?? null),
        take: takes[0] ?? null,
        takeGroup: together ? data.number : null,
        takeInName: together && (takes[0] ?? null) !== null,
        deliveryFolder: folder,
        chunkSize: data.chunkSize,
        priority: data.priority,
        billing,
        deadline: data.deadline === null ? null : new Date(data.deadline),
        upscale: data.upscale === 0 ? null : data.upscale,
        upscaleModel: data.upscale === 0 ? null : DEFAULT_UPSCALE_MODEL,
        recipeId: recipe.recipeId,
        recipeVersion: recipe.recipeVersion,
      };
      // Duas etapas (14/10/2026): sem a análise, nada sai — os frames vêm dela.
      if (job.probeAt === null) throw new ConflictError('SCENE_NOT_READ', WAIT_FOR_ANALYSIS);
      requireSceneNotBlocked(job.probe);
      const probe = ProbeResult.safeParse(job.probe);
      if (!probe.success) throw new ConflictError('PROBE_UNREADABLE', "The scene data can't be read anymore. Upload the scene again.");
      for (const take of takes) {
        if (take !== null && !(Array.isArray(probe.data.takes) && probe.data.takes.some((item) => item.nome === take))) throw invalid('take', `The take "${take}" is not in the scene.`);
      }
      // Os frames de cada take ANTES de gravar: um take com a faixa ilegível não deixa nenhum sair.
      const framesOf = new Map(takes.map((take) => [take, typed ?? parseFrames(frameRangeOf(probe.data, take))]));
      const frames = framesOf.get(takes[0] ?? null) ?? [];
      await tx.db.job.update({ where: { id: found.id }, data: { ...fields, framesFromScene: typed === null, frameList: formatFrames(frames), frameCount: frames.length } });
      return { status: await submitLocked(tx, found.id), framesOf, probe: job.probe, probeAt: job.probeAt };
    },
    QUEUE_TX,
  );
  if (!together) return { number: data.number, status: sent.status, jobs: [data.number] };

  // Os outros takes: um job novo cada, com a mesma cena e a mesma análise (nada é lido de novo).
  const draft = await ctx.db.job.findUniqueOrThrow({
    where: { id: found.id },
    select: { sceneFile: true, sceneKey: true, sceneBytes: true, sceneHash: true, c4dVersion: true, requiresOs: true, thumbKey: true, plannerProject: true },
  });
  const jobs = [data.number];
  for (const take of takes.slice(1)) {
    const created = await createJob(
      ctx,
      {
        name: nameOf(take),
        sceneFile: draft.sceneFile,
        sceneKey: draft.sceneKey,
        sceneBytes: draft.sceneBytes === null ? null : Number(draft.sceneBytes),
        sceneHash: draft.sceneHash,
        c4dVersion: draft.c4dVersion,
        take,
        requiresOs: draft.requiresOs,
        frames: formatFrames(sent.framesOf.get(take) ?? []),
        chunkSize: data.chunkSize,
        priority: data.priority,
        deadline: data.deadline,
        billing,
        upscale: data.upscale,
        recipe: recipeId,
        submit: true,
      },
      {
        thumbKey: draft.thumbKey,
        plannerProject: draft.plannerProject,
        owner: found.owner,
        takeGroup: data.number,
        deliveryFolder: folder ?? undefined,
        ...(sent.probeAt === null || sent.probe === null ? {} : { analysis: { probe: sent.probe as Prisma.InputJsonValue, at: sent.probeAt } }),
      },
    );
    jobs.push(created.number);
  }
  return { number: data.number, status: sent.status, jobs };
}

/** A faixa da cena para o take (a do take atual, sem take), ou o 422 de faixa ilegível. */
function frameRangeOf(probe: ProbeResult, take: string | null): string {
  const range = probeFrameRange(probe, take);
  return frameRangeLabel(range.inicio, range.fim, range.passo);
}

// ─────────────────────────────── A tela ───────────────────────────────

export interface NewJobScreen {
  /** O servidor tem o bucket. Sem ele, a tela diz "Uploads are not configured". */
  readonly uploads: boolean;
  /** O rascunho de `?draft=12` (o dono ou um ADMIN), ou `null`. */
  readonly draft: DraftView | null;
  /** `?draft=` apontava para um job que não existe (ou não é de quem olha): a tela dá 404. */
  readonly notFound: boolean;
  readonly priorityCeiling: number;
  /** As cenas que quem olha pode mandar (`.c4d`, `.blend`), pelas receitas que usa (etapa 5). */
  readonly sceneExtensions: readonly string[];
}

/** O que `/jobs/upscale` (o job avulso de upscale, marco 10) precisa: o bucket, o teto da prioridade, o "para quem". */
export interface NewUpscaleScreen {
  readonly uploads: boolean;
  readonly priorityCeiling: number;
  readonly billingChoice: BillingChoice;
}

export async function getNewUpscaleScreen(ctx: Ctx): Promise<NewUpscaleScreen> {
  const viewer = requireUser(ctx);
  return { uploads: ctx.storage !== undefined, priorityCeiling: priorityCeiling(viewer.role), billingChoice: await billingChoiceFor(ctx, viewer) };
}

/** O que `/jobs/new` precisa: se há bucket, e o rascunho que a URL pede (se pede). */
export async function getNewJobScreen(ctx: Ctx, input: { readonly draft?: string | string[] | undefined }): Promise<NewJobScreen> {
  const viewer = requireUser(ctx);
  const wanted = typeof input.draft === 'string' && input.draft !== '' ? input.draft : null;
  const draft = wanted === null ? null : await getJobDraft(ctx, { number: wanted });
  const sceneExtensions = sceneExtensionsFor(await usableRecipes(ctx));
  return { uploads: ctx.storage !== undefined, draft, notFound: wanted !== null && draft === null, priorityCeiling: priorityCeiling(viewer.role), sceneExtensions };
}
