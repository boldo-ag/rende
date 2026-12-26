/**
 * OS COMANDOS DO JOB — o que uma pessoa faz com um job: criar, mandar, pausar, retomar, cancelar,
 * repetir as falhas, mudar a prioridade, renderizar de novo e apagar (os dois últimos do marco 6). Um caso de uso por função, `ctx` primeiro, a entrada
 * validada com zod no próprio comando (o desenho de `src/lib/commands` de outro app nosso).
 *
 * QUEM PODE: todo mundo logado cria; só o dono do job, ou um ADMIN, mexe nele
 * (`src/lib/auth/permissions.ts`). A prioridade tem o teto do papel (ARTIST até 75).
 *
 * As travas seguem a ordem da fila (`queue.ts`): tarefas, depois o job. O status é conferido DE
 * NOVO com o job travado — entre a tela mostrar o botão e o clique chegar, uma máquina pode ter
 * terminado a última tarefa.
 *
 * Quem cria job: o envio pelo painel (`src/lib/uploads/scene-upload.ts`, no fim do upload, com o
 * id do envio) e o `npm run dev:job` (cena falsa ou `file:`), pelo MESMO `createJob`. O formulário
 * do rascunho ("Render") mora em `draft.ts`.
 */

import { z } from 'zod';

import { AgentOs, UPSCALE_CHUNK, UpscaleScale } from '@/lib/agent/protocol';
import { companyName, farmOf } from '@/lib/farm';
import { canUseRecipe, chooseRecipe, DEFAULT_RECIPE, recipeForScene, usableRecipes } from '@/lib/recipes/store';
import { RecipeId } from '@/lib/recipes/schema';
import { suggestProjectFor } from '@/lib/planner/projects';
import { canSeeJob, can, DEFAULT_PRIORITY, PRIORITY_MAX, PRIORITY_MIN, priorityCeiling, requireJobCreator, requireJobManager, requirePriorityAllowed } from '@/lib/auth/permissions';
import { parseInput, runInTx } from '@/lib/command';
import { requireUser, type Ctx } from '@/lib/ctx';
import { lockTaskRows } from '@/lib/db/queue-sql';
import type { JobStatus, Prisma, Role } from '@/lib/db/types';
import { ConflictError, ForbiddenError, NotFoundError } from '@/lib/errors';
import { formatFrames, parseFrames } from '@/lib/frames';
import { isBrowserImage, isSafeId, previewKey, SCENES_PREFIX, THUMBS_PREFIX } from '@/lib/storage/keys';

import { Billing, billingChoiceFor, ownsMachines, resolveBilling } from './billing';
import { recordEvent } from './events';
import { plural } from './labels';
import { WAIT_FOR_ANALYSIS } from './draft-rules';
import { blockingMessage } from './probe';
import { createRenderTasks, lockJob, NOT_YIELDING, QUEUE_TX, recountJob, tallyJob } from './queue';
import { JOB_ACTIONS, requireAction, requireDeletable, requirePriorityEditable, statusOnResume, statusOnRetry, type JobAction } from './status';
import { DEFAULT_CHUNK_SIZE, MAX_CHUNK_SIZE, planRenderTasks, PROBE_INDEX } from './tasks';
import { checkUpscaleImages, createStandaloneUpscaleTasks, DEFAULT_UPSCALE_MODEL, requireUpscaleOn, UpscaleChoice } from './upscale';

/** O número do job, como chega da URL (`/jobs/12`) ou do corpo. */
const JobNumber = z.coerce.number().int().positive().max(2_147_483_647);

/** O que toda ação devolve: o job e o status dele depois dela. */
export interface JobActionResult {
  readonly number: number;
  readonly status: JobStatus;
}

/** O job pelo número (o `#12` da tela), ou 404. Só o que a permissão precisa. */
async function findJob(ctx: Ctx, number: number): Promise<{ readonly id: string; readonly ownerId: string }> {
  // O job apagado (`deletedAt`) não existe para ninguém.
  const job = await ctx.db.job.findUnique({ where: { number, deletedAt: null }, select: { id: true, ownerId: true } });
  if (job === null) throw new NotFoundError('Job', `#${number}`, { hint: 'Check the job number in the Jobs list.' });
  return job;
}

// ─────────────────────────────── Criar ───────────────────────────────

export const CreateJobInput = z.object({
  name: z.string().trim().min(1).max(200),
  /** O nome do arquivo da cena (`CENA04_R3.c4d`). */
  sceneFile: z.string().trim().min(1).max(500),
  /** Onde a cena mora: `cenas/<id>/<arquivo>` no R2 (o envio), `file:/…` (dev), ou nulo (cena falsa). */
  sceneKey: z.string().trim().min(1).max(1024).nullable().default(null),
  sceneBytes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable().default(null),
  sceneHash: z.string().trim().min(1).max(128).nullable().default(null),
  c4dVersion: z.string().trim().min(1).max(64).nullable().default(null),
  /** O take a renderizar. Nulo: o take atual da cena. */
  take: z.string().trim().min(1).max(200).nullable().default(null),
  requiresOs: AgentOs.nullable().default(null),
  /** Os frames que a pessoa digitou (`1-100`). Nulo ou vazio: vêm da cena, pelo probe. */
  frames: z.string().max(10_000).nullable().default(null),
  chunkSize: z.number().int().min(1).max(MAX_CHUNK_SIZE).default(DEFAULT_CHUNK_SIZE),
  priority: z.number().int().min(PRIORITY_MIN).max(PRIORITY_MAX).default(DEFAULT_PRIORITY),
  deadline: z.iso.datetime({ offset: true }).nullable().default(null),
  /** Já mandar para a farm (senão o job nasce DRAFT, e só o probe roda). */
  submit: z.boolean().default(false),
  /** Para quem (marco 7). Nulo: o padrão do dono (`resolveBilling`). */
  billing: Billing.nullable().default(null),
  /** Marco 10: o upscale depois do render — 0 (sem), 2 ou 4. */
  upscale: UpscaleChoice.default(0),
  /** O renderizador (21/12/2026): o id da receita (`c4d-redshift`). Padrão: o Redshift. */
  recipe: RecipeId.optional(),
});
export type CreateJobInput = z.input<typeof CreateJobInput>;

export interface CreatedJob extends JobActionResult {
  readonly id: string;
}

/** O que só o código passa (nunca vem de fora): o id do envio que vira o job, e o thumb. */
export interface CreateJobExtra {
  /** O id do job: o do envio da cena (`SceneUpload.id`), que já está nas chaves do R2. */
  readonly id?: string;
  /** `thumbs/<id>.jpg`, quando o preview subiu. */
  readonly thumbKey?: string | null;
  /**
   * A análise do job de antes (o "Render again", 14/10/2026): a mesma cena, lida uma vez só. O job
   * nasce com o probe dela, e a tarefa de probe já feita — nada baixa a cena só para ler de novo.
   */
  readonly analysis?: { readonly probe: Prisma.InputJsonValue; readonly at: Date };
  /**
   * O projeto do Planner (marco 12): o do job de antes, no "Render again". Sem ele, o Rende sugere pelo nome
   * (`suggestProjectFor`); o artista troca no New job ou na página do job.
   */
  readonly plannerProject?: string | null;
  /**
   * Os takes mandados juntos (22/10/2026): o dono do rascunho (quem manda pode ser um admin), o número do
   * primeiro job e a pasta do Drive que eles dividem. Quem chama já conferiu a permissão.
   */
  readonly owner?: { readonly id: string; readonly role: Role };
  readonly takeGroup?: number;
  readonly deliveryFolder?: string;
  /**
   * O take no nome dos arquivos (28/11/2026). Ausente: verdadeiro só nos takes mandados juntos (com
   * `takeGroup` e take). O "Render again" passa o do job de antes.
   */
  readonly takeInName?: boolean;
}

/**
 * Cria o job com a tarefa de probe (todo job nasce com uma). Com `submit`, já manda: as tarefas de
 * render nascem agora se os frames foram digitados, ou no fim do probe se vêm da cena.
 */
export async function createJob(ctx: Ctx, input: unknown, extra: CreateJobExtra = {}): Promise<CreatedJob> {
  const data = parseInput(CreateJobInput, input);
  if (data.upscale !== 0) requireUpscaleOn();
  if (extra.id !== undefined && !isSafeId(extra.id)) throw new Error(`"${extra.id}" is not a job id.`);
  requireJobCreator(ctx.user);
  const owner = extra.owner ?? requireUser(ctx);
  requirePriorityAllowed(ctx.user, data.priority);
  const typed = data.frames === null || data.frames.trim() === '' ? null : parseFrames(data.frames);
  // Confere o tamanho do bloco ANTES de gravar: um job que não sabe se cortar não nasce.
  if (typed !== null) planRenderTasks(typed, data.chunkSize);
  // A receita: existe, está ligada e quem manda pode usar. O job guarda a versão de agora.
  // A receita pedida; sem ela, a padrão da cena (o Redshift para o `.c4d`, o Blender para o `.blend`, etapa 5).
  const recipe = await chooseRecipe(ctx, data.recipe ?? (await defaultRecipeFor(ctx, data.sceneFile)), data.sceneFile);
  const billing = resolveBilling(await billingChoiceFor(ctx, owner), data.billing, false);
  const plannerProject = extra.plannerProject !== undefined ? extra.plannerProject : await suggestProjectFor(ctx, data.name);

  return runInTx(
    ctx,
    async (tx) => {
      const job = await tx.db.job.create({
        data: {
          ...(extra.id === undefined ? {} : { id: extra.id }),
          thumbKey: extra.thumbKey ?? null,
          plannerProject,
          takeGroup: extra.takeGroup ?? null,
          takeInName: data.take !== null && (extra.takeInName ?? extra.takeGroup !== undefined),
          deliveryFolder: extra.deliveryFolder ?? null,
          name: data.name,
          ownerId: owner.id,
          priority: data.priority,
          billing,
          deadline: data.deadline === null ? null : new Date(data.deadline),
          sceneFile: data.sceneFile,
          sceneKey: data.sceneKey,
          sceneBytes: data.sceneBytes === null ? null : BigInt(data.sceneBytes),
          sceneHash: data.sceneHash,
          c4dVersion: data.c4dVersion,
          take: data.take,
          requiresOs: data.requiresOs,
          framesFromScene: typed === null,
          frameList: typed === null ? null : formatFrames(typed),
          frameCount: typed === null ? 0 : typed.length,
          chunkSize: data.chunkSize,
          upscale: data.upscale === 0 ? null : data.upscale,
          upscaleModel: data.upscale === 0 ? null : DEFAULT_UPSCALE_MODEL,
          recipeId: recipe.recipeId,
          recipeVersion: recipe.recipeVersion,
          createdAt: tx.now,
          ...(extra.analysis === undefined ? {} : { probe: extra.analysis.probe, probeAt: extra.analysis.at }),
        },
        select: { id: true, number: true },
      });
      await tx.db.task.create({
        data: { jobId: job.id, kind: 'PROBE', index: PROBE_INDEX, ...(extra.analysis === undefined ? {} : { status: 'DONE', finishedAt: tx.now }) },
      });
      await lockJob(tx, job.id);
      await recordEvent(tx, { jobId: job.id, kind: 'job.created', message: `Created from ${data.sceneFile}.` });
      const status = data.submit ? await submitLocked(tx, job.id) : await recountJob(tx, job.id);
      return { id: job.id, number: job.number, status };
    },
    { ...QUEUE_TX, label: 'job.createJob' },
  );
}

/** A receita padrão de uma cena (etapa 5); o Redshift quando nenhuma que a pessoa pode usar lê a extensão. */
async function defaultRecipeFor(ctx: Ctx, sceneFile: string): Promise<string> {
  return recipeForScene(await usableRecipes(ctx), sceneFile)?.id ?? DEFAULT_RECIPE;
}

// ─────────────────────────────── O job avulso de upscale (marco 10) ───────────────────────────────

export const CreateUpscaleJobInput = z.object({
  name: z.string().trim().min(1).max(200),
  /** O zip das imagens (`Fotos.zip`). */
  sceneFile: z.string().trim().min(1).max(500),
  /** `cenas/<id>/<arquivo>` no R2, ou `file:/…` (dev). */
  sceneKey: z.string().trim().min(1).max(1024),
  sceneBytes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable().default(null),
  /** As imagens da raiz do zip (o navegador lista; o servidor confere e ordena). */
  images: z.array(z.string().trim().min(1).max(512)).min(1).max(20_000),
  scale: UpscaleScale,
  priority: z.number().int().min(PRIORITY_MIN).max(PRIORITY_MAX).default(DEFAULT_PRIORITY),
  /** Para quem (marco 7). Nulo: o padrão do dono. */
  billing: Billing.nullable().default(null),
});
export type CreateUpscaleJobInput = z.input<typeof CreateUpscaleJobInput>;

/**
 * Cria o job avulso de upscale (marco 10) já mandado: sem probe (não há cena de C4D), com uma tarefa
 * UPSCALE por bloco de `UPSCALE_CHUNK` imagens. O id é o do envio do zip (`extra.id`).
 */
export async function createUpscaleJob(ctx: Ctx, input: unknown, extra: { readonly id?: string } = {}): Promise<CreatedJob> {
  requireUpscaleOn();
  const data = parseInput(CreateUpscaleJobInput, input);
  if (extra.id !== undefined && !isSafeId(extra.id)) throw new Error(`"${extra.id}" is not a job id.`);
  requireJobCreator(ctx.user);
  const owner = requireUser(ctx);
  requirePriorityAllowed(ctx.user, data.priority);
  const images = checkUpscaleImages(data.images);
  const billing = resolveBilling(await billingChoiceFor(ctx, owner), data.billing, false);

  return runInTx(
    ctx,
    async (tx) => {
      const job = await tx.db.job.create({
        data: {
          ...(extra.id === undefined ? {} : { id: extra.id }),
          kind: 'UPSCALE',
          name: data.name,
          ownerId: owner.id,
          priority: data.priority,
          billing,
          // O "arquivo da cena" do agente é a primeira imagem: é por ela que ele acha o zip extraído.
          sceneFile: images[0] as string,
          sceneKey: data.sceneKey,
          sceneBytes: data.sceneBytes === null ? null : BigInt(data.sceneBytes),
          upscale: data.scale,
          upscaleModel: DEFAULT_UPSCALE_MODEL,
          upscaleInputs: images,
          frameCount: images.length,
          chunkSize: UPSCALE_CHUNK,
          status: 'QUEUED',
          submittedAt: tx.now,
          createdAt: tx.now,
        },
        select: { id: true, number: true },
      });
      await lockJob(tx, job.id);
      await recordEvent(tx, { jobId: job.id, kind: 'job.created', message: `Created from ${data.sceneFile}: ${plural(images.length, 'image')} to upscale ${data.scale}×.` });
      await createStandaloneUpscaleTasks(tx, job.id, images.length, data.scale);
      const status = await recountJob(tx, job.id);
      return { id: job.id, number: job.number, status };
    },
    { ...QUEUE_TX, label: 'job.createUpscaleJob' },
  );
}

// ─────────────────────────────── As ações ───────────────────────────────

/**
 * A cena tem textura faltando em material padrão em uso (probe v3)? Então o job não sai: o
 * `Commandline` abortaria cada tarefa. 409, com a textura e o material na frase.
 */
export function requireSceneNotBlocked(probe: unknown): void {
  const blocked = blockingMessage(probe);
  if (blocked !== null) throw new ConflictError('SCENE_BLOCKED', blocked);
}

/**
 * Duas etapas, como outra farm (14/10/2026): quem manda pela tela (o formulário, o "Send to farm" do
 * rascunho) só manda depois da análise, com os frames já definidos. 409 antes dela.
 */
export function requireAnalyzed(job: { readonly probeAt: Date | null; readonly frameList: string | null }): void {
  if (job.probeAt === null || job.frameList === null) throw new ConflictError('SCENE_NOT_READ', WAIT_FOR_ANALYSIS);
}

/** Mandar para a farm, com o job já travado. */
export async function submitLocked(tx: Ctx, jobId: string): Promise<JobStatus> {
  const job = await tx.db.job.findUniqueOrThrow({ where: { id: jobId }, select: { status: true, frameList: true, chunkSize: true, probe: true } });
  requireAction('submit', { status: job.status, failedTasks: 0 });
  requireSceneNotBlocked(job.probe);
  let tasks = 0;
  if (job.frameList !== null && (await tx.db.task.count({ where: { jobId, kind: 'RENDER' } })) === 0) {
    tasks = await createRenderTasks(tx, jobId, parseFrames(job.frameList), job.chunkSize);
  }
  await tx.db.job.update({ where: { id: jobId }, data: { status: 'QUEUED', submittedAt: tx.now } });
  await recordEvent(tx, {
    jobId,
    kind: 'job.submitted',
    message: job.frameList === null ? 'Sent to the farm. The tasks come when the scene is read.' : `Sent to the farm: ${plural(tasks, 'task')}.`,
  });
  return recountJob(tx, jobId);
}

async function submitJob(ctx: Ctx, jobId: string): Promise<JobStatus> {
  return runInTx(
    ctx,
    async (tx) => {
      await lockJob(tx, jobId);
      const job = await tx.db.job.findUniqueOrThrow({ where: { id: jobId }, select: { probeAt: true, frameList: true, owner: { select: { id: true, role: true } } } });
      requireAnalyzed(job);
      // Quem aluga máquina escolhe "para quem" (marco 7): isso só se faz no formulário.
      if ((await billingChoiceFor(tx, job.owner)) === 'choose') {
        throw new ConflictError('CHOOSE_BILLING', `Choose who this job is for (${companyName(farmOf())}, or your machines) in the form: open the job and use Open the form.`);
      }
      return submitLocked(tx, jobId);
    },
    { ...QUEUE_TX, label: 'job.submitJob' },
  );
}

/** Pausar: nada novo sai do job; o que está rodando termina. */
async function pauseJob(ctx: Ctx, jobId: string): Promise<JobStatus> {
  return runInTx(
    ctx,
    async (tx) => {
      const status = await lockJob(tx, jobId);
      requireAction('pause', { status, failedTasks: 0 });
      await tx.db.job.update({ where: { id: jobId }, data: { status: 'PAUSED' } });
      await recordEvent(tx, { jobId, kind: 'job.paused', message: 'Paused. Running tasks finish; nothing new starts.' });
      return recountJob(tx, jobId);
    },
    { ...QUEUE_TX, label: 'job.pauseJob' },
  );
}

async function resumeJob(ctx: Ctx, jobId: string): Promise<JobStatus> {
  return runInTx(
    ctx,
    async (tx) => {
      const status = await lockJob(tx, jobId);
      requireAction('resume', { status, failedTasks: 0 });
      await tx.db.job.update({ where: { id: jobId }, data: { status: statusOnResume(await tallyJob(tx, jobId)) } });
      await recordEvent(tx, { jobId, kind: 'job.resumed', message: 'Resumed.' });
      return recountJob(tx, jobId);
    },
    { ...QUEUE_TX, label: 'job.resumeJob' },
  );
}

/**
 * Cancelar: as tarefas na fila viram CANCELED, e as que estão rodando também — a máquina recebe
 * `stop: true` no próximo sinal de vida e larga o render. Um fim ou uma falha que chegue depois
 * dela é 409 (a tarefa não é mais da máquina).
 */
async function cancelJob(ctx: Ctx, jobId: string): Promise<JobStatus> {
  return runInTx(
    ctx,
    async (tx) => {
      // Tarefas primeiro (a ordem das travas). A segunda passada, com o job travado, pega a tarefa
      // que nasceu no meio (o fim de um probe).
      await lockTaskRows(tx.db, jobId, ['QUEUED', 'RUNNING']);
      const status = await lockJob(tx, jobId);
      requireAction('cancel', { status, failedTasks: 0 });
      await lockTaskRows(tx.db, jobId, ['QUEUED', 'RUNNING']);
      const running = await tx.db.task.findMany({ where: { jobId, status: 'RUNNING' }, select: { id: true } });
      await tx.db.taskAttempt.updateMany({ where: { taskId: { in: running.map((task) => task.id) }, outcome: 'RUNNING' }, data: { outcome: 'CANCELED', finishedAt: tx.now } });
      await tx.db.task.updateMany({
        where: { jobId, status: { in: ['QUEUED', 'RUNNING'] } },
        data: { status: 'CANCELED', machineId: null, leaseUntil: null, framesDone: 0, finishedAt: tx.now, ...NOT_YIELDING },
      });
      await tx.db.job.update({ where: { id: jobId }, data: { status: 'CANCELED', finishedAt: tx.now } });
      await recordEvent(tx, {
        jobId,
        kind: 'job.canceled',
        message: running.length === 0 ? 'Canceled.' : `Canceled. ${plural(running.length, 'machine')} told to stop.`,
      });
      return recountJob(tx, jobId);
    },
    { ...QUEUE_TX, label: 'job.cancelJob' },
  );
}

/** "Retry failed": as tarefas FAILED voltam para a fila, com as três tentativas de novo. */
async function retryFailed(ctx: Ctx, jobId: string): Promise<JobStatus> {
  return runInTx(
    ctx,
    async (tx) => {
      await lockTaskRows(tx.db, jobId, ['FAILED']);
      const status = await lockJob(tx, jobId);
      const failed = await tx.db.task.count({ where: { jobId, status: 'FAILED' } });
      requireAction('retry', { status, failedTasks: failed });
      await tx.db.task.updateMany({ where: { jobId, status: 'FAILED' }, data: { status: 'QUEUED', failures: 0, finishedAt: null } });
      const job = await tx.db.job.findUniqueOrThrow({ where: { id: jobId }, select: { status: true, submittedAt: true } });
      await tx.db.job.update({ where: { id: jobId }, data: { status: statusOnRetry(job), finishedAt: null } });
      await recordEvent(tx, { jobId, kind: 'job.retried', message: `Retrying ${plural(failed, 'failed task')}.` });
      return recountJob(tx, jobId);
    },
    { ...QUEUE_TX, label: 'job.retryFailed' },
  );
}

const ACTIONS: Readonly<Record<JobAction, (ctx: Ctx, jobId: string) => Promise<JobStatus>>> = {
  submit: submitJob,
  pause: pauseJob,
  resume: resumeJob,
  cancel: cancelJob,
  retry: retryFailed,
};

export const JobActionInput = z.object({
  number: JobNumber,
  action: z.enum(JOB_ACTIONS),
});
export type JobActionInput = z.input<typeof JobActionInput>;

/** Uma ação sobre o job (`POST /api/jobs/12/pause`). Dono ou ADMIN. */
export async function runJobAction(ctx: Ctx, input: unknown): Promise<JobActionResult> {
  const { number, action } = parseInput(JobActionInput, input);
  const job = await findJob(ctx, number);
  requireJobManager(ctx.user, job);
  const status = await ACTIONS[action](ctx, job.id);
  return { number, status };
}

// ─────────────────────────────── Prioridade ───────────────────────────────

export const SetJobPriorityInput = z.object({
  number: JobNumber,
  priority: z.number().int().min(PRIORITY_MIN).max(PRIORITY_MAX),
});
export type SetJobPriorityInput = z.input<typeof SetJobPriorityInput>;

/** Mudar a prioridade (`PATCH /api/jobs/12`). Dono ou ADMIN, até o teto do papel. */
export async function setJobPriority(ctx: Ctx, input: unknown): Promise<JobActionResult & { readonly priority: number }> {
  const data = parseInput(SetJobPriorityInput, input);
  const found = await findJob(ctx, data.number);
  requireJobManager(ctx.user, found);
  requirePriorityAllowed(ctx.user, data.priority);
  return runInTx(
    ctx,
    async (tx) => {
      const status = await lockJob(tx, found.id);
      requirePriorityEditable(status);
      const before = await tx.db.job.findUniqueOrThrow({ where: { id: found.id }, select: { priority: true } });
      if (before.priority !== data.priority) {
        await tx.db.job.update({ where: { id: found.id }, data: { priority: data.priority } });
        await recordEvent(tx, { jobId: found.id, kind: 'job.priority', message: `Priority changed from ${before.priority} to ${data.priority}.` });
      }
      return { number: data.number, status, priority: data.priority };
    },
    { ...QUEUE_TX, label: 'job.setJobPriority' },
  );
}

// ─────────────────────────────── O projeto do Planner (marco 12) ───────────────────────────────

export const SetJobProjectInput = z.object({
  number: JobNumber,
  /** O código do projeto no Planner, ou `null` (sem projeto). */
  plannerProject: z.string().trim().min(1).max(64).nullable(),
});

/** Ligar o job a um projeto do Planner (`PATCH /api/jobs/12` com `{ plannerProject }`). Dono ou ADMIN, em qualquer status. */
export async function setJobPlannerProject(ctx: Ctx, input: unknown): Promise<{ readonly number: number; readonly plannerProject: string | null }> {
  const data = parseInput(SetJobProjectInput, input);
  const found = await findJob(ctx, data.number);
  requireJobManager(ctx.user, found);
  const project = data.plannerProject === null ? null : await ctx.db.plannerProject.findUnique({ where: { code: data.plannerProject }, select: { code: true, name: true } });
  if (data.plannerProject !== null && project === null) throw new NotFoundError('Planner project', data.plannerProject, { hint: 'Pick one from the list.' });
  const before = await ctx.db.job.findUniqueOrThrow({ where: { id: found.id }, select: { plannerProject: true } });
  if (before.plannerProject !== data.plannerProject) {
    await ctx.db.job.update({ where: { id: found.id }, data: { plannerProject: data.plannerProject } });
    await recordEvent(ctx, { jobId: found.id, kind: 'job.project', message: project === null ? 'No Planner project now.' : `Planner project: ${project.name}.` });
  }
  return { number: data.number, plannerProject: data.plannerProject };
}

// ─────────────────────────────── Renderizar de novo (marco 6) ───────────────────────────────

export const RenderAgainInput = z.object({
  number: JobNumber,
  /** Padrão: o nome do job de antes. */
  name: z.string().trim().min(1).max(200).optional(),
  /** Os frames (`1-100`). Padrão (ou vazio): os do job de antes — sempre explícitos (14/10/2026). */
  frames: z.string().max(10_000).nullable().optional(),
  chunkSize: z.number().int().min(1).max(MAX_CHUNK_SIZE).optional(),
  /** Padrão: a do job de antes, até o teto de quem pede. */
  priority: z.number().int().min(PRIORITY_MIN).max(PRIORITY_MAX).optional(),
  /** O renderizador (21/12/2026), o id da receita. Padrão: o do job de antes, se quem pede pode usar; senão, o Redshift. */
  recipe: RecipeId.optional(),
});
export type RenderAgainInput = z.input<typeof RenderAgainInput>;

/**
 * "Render again" (`POST /api/jobs/12/again`): um job novo, já mandado, com a cena do job de antes —
 * a mesma chave do R2, o mesmo thumb, sem upload. O dono é quem pede (todo mundo logado cria job), e
 * valem as regras do `createJob`: o teto da prioridade do papel. A análise do job de antes vem junto
 * (a mesma cena: nada é lido de novo, 14/10/2026), e os frames são sempre explícitos: os digitados, ou
 * os do job de antes. A cena precisa estar no R2 ainda: a regra de 30 dias do bucket a apaga.
 *
 * O `rerender` do worker (`worker/cli/rerender.ts`) chama este mesmo comando, com o dono do job de
 * antes como ator.
 */
export async function renderAgain(ctx: Ctx, input: unknown): Promise<CreatedJob & { readonly from: number }> {
  const data = parseInput(RenderAgainInput, input);
  const actor = requireUser(ctx);
  const old = await ctx.db.job.findUnique({
    where: { number: data.number },
    select: {
      id: true, status: true, name: true, sceneFile: true, sceneKey: true, sceneBytes: true, sceneHash: true, c4dVersion: true,
      take: true, requiresOs: true, frameList: true, chunkSize: true, priority: true, thumbKey: true, ownerId: true, billing: true, deletedAt: true,
      probe: true, probeAt: true, kind: true, upscale: true, plannerProject: true, takeInName: true,
      recipe: { select: { id: true, access: true } },
    },
  });
  // O job pessoal de outra pessoa não existe para quem pede (marco 7).
  if (old === null || old.deletedAt !== null || !canSeeJob(actor, old)) throw new NotFoundError('Job', `#${data.number}`, { hint: 'Check the job number in the Jobs list.' });
  if (old.status === 'DRAFT') throw new ConflictError('JOB_IS_DRAFT', 'This job was never sent. Send it to the farm instead.');
  if (old.kind === 'UPSCALE') throw new ConflictError('UPSCALE_JOB', 'This is an upscale job, with no scene to render. Upload the images again with New upscale job.');
  if (old.sceneKey === null) throw new ConflictError('NO_SCENE', `Job #${data.number} has no scene in the farm storage.`);
  if (ctx.storage !== undefined && old.sceneKey.startsWith(SCENES_PREFIX) && (await ctx.storage.head(old.sceneKey)) === null) {
    throw new ConflictError('SCENE_GONE', `The scene of job #${data.number} is no longer in the farm storage (scenes are kept for 30 days). Upload it again with New job.`);
  }
  const frames = data.frames === undefined || data.frames === null || data.frames.trim() === '' ? old.frameList : data.frames;
  if (frames === null) throw new ConflictError('NO_FRAMES', `Job #${data.number} never had its frames: its scene was not analyzed. Type the frames, or upload the scene again with New job.`);

  const created = await createJob(
    ctx,
    {
      name: data.name ?? old.name,
      sceneFile: old.sceneFile,
      sceneKey: old.sceneKey,
      sceneBytes: old.sceneBytes === null ? null : Number(old.sceneBytes),
      sceneHash: old.sceneHash,
      c4dVersion: old.c4dVersion,
      take: old.take,
      requiresOs: old.requiresOs,
      frames,
      // O padrão de hoje (1), e não o do job de antes (16/10/2026: os jobs velhos tinham 10).
      chunkSize: data.chunkSize ?? DEFAULT_CHUNK_SIZE,
      priority: data.priority ?? Math.min(old.priority, priorityCeiling(actor.role)),
      submit: true,
      // O mesmo "para quem" do job de antes (o pessoal só para o dono dele, que é quem o vê).
      billing: old.billing,
      // O mesmo upscale do job de antes (marco 10), se ele ainda está ligado na farm.
      upscale: !farmOf().upscale ? 0 : old.upscale === 2 || old.upscale === 4 ? old.upscale : 0,
      // A receita pedida, ou a do job de antes (09/11/2026), se quem pede pode usar; senão, o Redshift.
      recipe: data.recipe ?? (canUseRecipe(actor, old.recipe) ? old.recipe.id : DEFAULT_RECIPE),
    },
    // O take no nome dos arquivos, como no job de antes (28/11/2026): o After lê pelo nome.
    { thumbKey: old.thumbKey, plannerProject: old.plannerProject, takeInName: old.takeInName, ...(old.probeAt === null || old.probe === null ? {} : { analysis: { probe: old.probe as Prisma.InputJsonValue, at: old.probeAt } }) },
  );
  await recordEvent(ctx, { jobId: created.id, kind: 'job.again', message: `Renders the scene of job #${data.number} again.` });
  await recordEvent(ctx, { jobId: old.id, kind: 'job.again', message: `Rendered again as job #${created.number}.` });
  return { ...created, from: data.number };
}

// ─────────────────────────────── Apagar (marco 6) ───────────────────────────────

export const DeleteJobInput = z.object({ number: JobNumber });
export type DeleteJobInput = z.input<typeof DeleteJobInput>;

export interface DeletedJob {
  readonly number: number;
  /** Quantos objetos do R2 foram para a lixeira (`StorageTrash`), que o worker apaga. */
  readonly files: number;
}

/**
 * Apagar (`DELETE /api/jobs/12`). Dono ou ADMIN, só o job pausado, cancelado ou feito
 * (`requireDeletable`). Desde 14/10/2026 o job NÃO sai do banco: ele some das telas (`deletedAt`),
 * mas as tarefas e as tentativas ficam, porque são as horas das máquinas no relatório e o pagamento
 * dos locadores. O resto sai na mesma transação: as tarefas na fila viram canceladas, a entrega no
 * Drive que esperava é desfeita, os arquivos saem do banco e os objetos do R2 vão para a lixeira — os
 * frames e as miniaturas deles, e a cena e o thumb só se nenhum outro job (não apagado) usa a mesma chave (o "Render again"
 * reaproveita). O que já foi para o Drive fica lá.
 *
 * As travas na ordem da fila: as tarefas na fila e rodando (nenhuma máquina pega o probe de um
 * rascunho no meio), depois o job.
 */
export async function deleteJob(ctx: Ctx, input: unknown): Promise<DeletedJob> {
  const { number } = parseInput(DeleteJobInput, input);
  const found = await findJob(ctx, number);
  requireJobManager(ctx.user, found);
  return runInTx(
    ctx,
    async (tx) => {
      await lockTaskRows(tx.db, found.id, ['QUEUED', 'RUNNING']);
      const status = await lockJob(tx, found.id);
      const runningTasks = await tx.db.task.count({ where: { jobId: found.id, status: 'RUNNING' } });
      const delivery = await tx.db.delivery.findUnique({ where: { jobId: found.id }, select: { status: true } });
      requireDeletable({ status, runningTasks, delivering: delivery?.status === 'DELIVERING' });

      const job = await tx.db.job.findUniqueOrThrow({ where: { id: found.id }, select: { sceneKey: true, thumbKey: true } });
      const outputs = await tx.db.outputFile.findMany({ where: { jobId: found.id, key: { not: null } }, select: { id: true, name: true, key: true } });
      const keys = new Set(outputs.flatMap((output) => (output.key === null ? [] : [output.key])));
      const others = { id: { not: found.id }, deletedAt: null };
      if (job.sceneKey?.startsWith(SCENES_PREFIX) === true && (await tx.db.job.count({ where: { ...others, sceneKey: job.sceneKey } })) === 0) keys.add(job.sceneKey);
      if (job.thumbKey?.startsWith(THUMBS_PREFIX) === true && (await tx.db.job.count({ where: { ...others, thumbKey: job.thumbKey } })) === 0) keys.add(job.thumbKey);
      // As miniaturas dos cards (16/10/2026) vão junto, mas não contam como arquivo do job. A que nunca foi
      // feita sai da lixeira sem erro: apagar o que não existe no R2 dá certo.
      const previews = outputs.filter((output) => isBrowserImage(output.name)).map((output) => previewKey(number, output.id));
      const trash = [...keys, ...previews];
      if (trash.length > 0) await tx.db.storageTrash.createMany({ data: trash.map((key) => ({ key, createdAt: tx.now })), skipDuplicates: true });

      await tx.db.outputFile.deleteMany({ where: { jobId: found.id } });
      await tx.db.task.updateMany({ where: { jobId: found.id, status: 'QUEUED' }, data: { status: 'CANCELED', finishedAt: tx.now } });
      await tx.db.delivery.deleteMany({ where: { jobId: found.id } });
      await tx.db.job.update({ where: { id: found.id }, data: { deletedAt: tx.now } });
      return { number, files: keys.size };
    },
    { ...QUEUE_TX, label: 'job.deleteJob' },
  );
}

// ─────────────────────────────── "Not Acme work" (marco 7) ───────────────────────────────

export const NotCompanyWorkInput = z.object({ number: JobNumber });

/**
 * A auditoria do fim do mês (notas internas): o admin marca que um job "da empresa" de
 * quem aluga máquinas não era trabalho da empresa. Ele vira pessoal — sai do pagamento do locador, só
 * roda nas máquinas dele dali em diante e só ele e os admins o veem. Fica na linha do tempo.
 */
export async function markNotCompanyWork(ctx: Ctx, input: unknown): Promise<JobActionResult> {
  const { number } = parseInput(NotCompanyWorkInput, input);
  const actor = requireUser(ctx);
  if (!can(actor.role, 'job:manage-any')) throw new ForbiddenError(`Only an admin can mark a job as not ${companyName(farmOf())} work.`, { hint: 'Ask a Rende admin.' });
  const found = await ctx.db.job.findUnique({ where: { number, deletedAt: null }, select: { id: true, ownerId: true, billing: true } });
  if (found === null) throw new NotFoundError('Job', `#${number}`, { hint: 'Check the job number in the Jobs list.' });
  if (found.billing === 'PERSONAL') throw new ConflictError('ALREADY_PERSONAL', 'This job is already personal.');
  if (!(await ownsMachines(ctx, found.ownerId))) {
    throw new ConflictError('OWNER_HAS_NO_MACHINES', `Only a job of someone who rents machines to ${companyName(farmOf())} can be personal.`);
  }
  return runInTx(
    ctx,
    async (tx) => {
      const status = await lockJob(tx, found.id);
      await tx.db.job.update({ where: { id: found.id }, data: { billing: 'PERSONAL' } });
      await recordEvent(tx, { jobId: found.id, kind: 'job.billing', message: `Marked as not ${companyName(farmOf())} work: it is personal now, and ${companyName(farmOf())} does not pay for its render hours.` });
      return { number, status };
    },
    { ...QUEUE_TX, label: 'job.markNotCompanyWork' },
  );
}
