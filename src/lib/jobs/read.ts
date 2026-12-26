/**
 * O QUE AS TELAS DE JOB LEEM — `/jobs` e `/jobs/[number]`, já no formato da tela (rótulos, tons,
 * frações de progresso, "5 min ago"). A tela não calcula nada: recebe pronto (a lei de camadas do
 * outro app nosso, `scripts/check-layering.mjs`).
 *
 * Todo mundo logado vê todos os jobs. As AÇÕES que a tela oferece saem daqui também
 * (`actions`): dono ou admin, e só as que valem no status de agora — a mesma conta que a trava do
 * comando faz quando o clique chega.
 *
 * A URGÊNCIA (marco 5): a peça da tarefa que o worker pediu para ceder diz "Yielding" enquanto a
 * máquina termina o frame, e o job urgente diz quantas máquinas estão abrindo espaço para ele.
 *
 * AS IMAGENS (marco 4): o thumb do `.c4d` e os frames PNG que já saíram são links de leitura do R2
 * (`src/lib/storage/links.ts`), e só saem para o DONO do job ou um ADMIN. Para os outros, a tela
 * mostra o lugar vazio e os nomes. EXR não tem preview no navegador: vai só o nome.
 *
 * OS FRAMES AO VIVO (0.7.0): cada frame chega assim que termina, e a faixa mostra os que chegaram
 * por último (até `FRAMES_SHOWN`), na ordem dos frames — num job de 240 frames, o frame que acabou de
 * sair aparece, e não só os 48 primeiros.
 *
 * A ENTREGA NO DRIVE (0.9.0): o job mostra o estado da entrega (esperando, subindo com o progresso,
 * entregue, falhou) e o link da pasta no Drive ("Open in Drive", o "Download do Drive" da farm antiga)
 * para todo mundo — o Drive é quem decide quem abre. O botão de pedir ("Deliver again") é do dono e
 * do ADMIN. A lista marca o job entregue.
 */

import { z } from 'zod';

import { plannerChoices } from '@/lib/planner/projects';
import { can as roleCan, canManageJob, canSeeJob, priorityCeiling } from '@/lib/auth/permissions';
import { requireUser, type Ctx } from '@/lib/ctx';
import type { JobStatus, Prisma, Role } from '@/lib/db/types';
import { deliverAction, deliveryView, type DeliveryView } from '@/lib/delivery/state';
import { farmOf } from '@/lib/farm';
import { isBrowserImage } from '@/lib/storage/keys';
import { imageUrl, previewPath } from '@/lib/storage/links';
import { FARM_TIME_ZONE } from '@/lib/timezone';
import { formatBytes } from '@/lib/uploads/progress';

import { canUseRecipe, DEFAULT_RECIPE, usableRecipes, type RecipeChoice } from '@/lib/recipes/store';
import { jobStatusView, renderLabelOf, renderWarningOf, type AnalysisJob } from './analysis';
import { billingChoiceFor } from './billing';
import { hasBucketScene } from './scene-download';
import { ago, framesProgressLabel, plural, progressFraction, workingLabel, type Tone } from './labels';
import { buildFramesView, formatDuration, type FramesView } from './frames-view';
import { frameCards, taskTiles, type FrameCard, type TaskTile } from './job-board';
import { ACTIVE_STATUSES, FINISHED_STATUSES, RECENT_JOBS, sidebarGroups, type SidebarGroup } from './sidebar-view';
import { upscaleLabel } from './upscale';
import { summarizeProbe, type ProbeSummary } from './probe';
import { filterJobs, isSearching } from './search';
import { canDeleteJob, canEditPriority, canTakeAction } from './status';

/** O job "anda" (a tela se atualiza sozinha): na fila, renderizando, ou com tarefa rodando. */
const MOVING: readonly JobStatus[] = ['QUEUED', 'RENDERING'];

/**
 * Anda: na fila ou renderizando; com tarefa rodando (o pausado termina a dele); ou o rascunho com
 * o probe por vir.
 */
function isMoving(job: { readonly status: JobStatus; readonly probeAt: Date | null }, running: number): boolean {
  return MOVING.includes(job.status) || running > 0 || (job.status === 'DRAFT' && job.probeAt === null);
}

// ─────────────────────────────── A lista ───────────────────────────────

export interface JobRow {
  readonly number: number;
  readonly name: string;
  /** O preview do `.c4d` (só para o dono e o ADMIN), ou `null`. */
  readonly thumbUrl: string | null;
  readonly owner: string;
  readonly statusLabel: string;
  readonly tone: Tone;
  readonly progress: number;
  readonly progressLabel: string;
  readonly priority: number;
  /** Quantas máquinas e placas renderizam (ou fazem upscale) nele agora, ou `null` (16/10/2026). */
  readonly working: { readonly short: string; readonly long: string } | null;
  readonly submitted: string;
  /** O zip está no Drive (a última entrega deu certo, e nada mais novo espera). */
  readonly delivered: boolean;
  /**
   * A pasta do job no Drive, da última entrega que deu certo (21/10/2026: o botão "Drive" na lista), ou
   * `null`. Vale enquanto uma entrega nova roda. Para todo mundo, como na página do job.
   */
  readonly driveUrl: string | null;
  /** O job é de quem olha (21/10/2026: o switch "Only mine" da busca). */
  readonly mine: boolean;
  /** Job pessoal de um locador (marco 7): roda só nas máquinas dele. */
  readonly personal: boolean;
  /** "Delete" na lista (14/10/2026): o dono ou o admin, com o job pausado, cancelado ou feito. */
  readonly canDelete: boolean;
  /** "Pause" e "Resume" na lista (14/10/2026): o dono ou o admin, quando a ação vale. */
  readonly canPause: boolean;
  readonly canResume: boolean;
  /**
   * As duas etapas (14/10/2026): o rascunho já analisado sai daqui mesmo, sem abrir o job — o botão
   * diz quantos frames (`Render 331 frames`). `null`: não dá (não analisado, bloqueado, ou de outra pessoa).
   */
  readonly renderLabel: string | null;
  /** O aviso da cena em "Current Frame" (sai um frame só), no botão. */
  readonly renderWarning: string | null;
}

export interface JobList {
  readonly rows: readonly JobRow[];
  /** Algum job andando: a lista se atualiza a cada 5 s. */
  readonly active: boolean;
  /** Há mais jobs terminados (ou achados pela busca) além destes: o "Load more". */
  readonly more: boolean;
  /** Quantos terminados (ou achados) a lista trouxe nesta página. */
  readonly limit: number;
  /** A busca que o servidor fez (3 caracteres ou mais), ou `null`. */
  readonly query: string | null;
}

/**
 * A LISTA AOS POUCOS (13/11/2026, a lista só crescia). Os jobs que não
 * terminaram (rascunho, na fila, renderizando, pausado) vêm sempre; dos terminados, os `LIST_PAGE` mais
 * novos, e o "Load more" pede mais `LIST_PAGE`. A busca roda aqui, em todos os jobs que a pessoa vê (antes
 * ela só achava nos 200 que a tela tinha), e devolve os `limit` mais perto.
 */
export const LIST_PAGE = 50;
/** O teto do "Load more" e dos não terminados. */
export const LIST_MAX = 1000;
/** Os ativos e os rascunhos (a barra dos jobs ainda usa `LIST_LIMIT`). */
const LIST_LIMIT = 200;

export const ListJobsInput = z.object({
  // Cada campo cai no padrão sozinho: um `?limit=abc` na barra não pode apagar a busca nem o "Only mine".
  limit: z.coerce.number().int().min(1).max(LIST_MAX).optional().catch(undefined),
  q: z.string().max(200).optional().catch(undefined),
  mine: z.boolean().optional().catch(undefined),
});

/**
 * O filtro de quem vê (marco 7, `canSeeJob`): o admin vê tudo; os outros, os jobs deles e (com
 * `job:read`) os da empresa. O locador de fora vê só os dele.
 */
export function visibleJobsWhere(viewer: { readonly id: string; readonly role: Role }): Prisma.JobWhereInput {
  // O job apagado (`deletedAt`) não aparece para ninguém.
  if (roleCan(viewer.role, 'job:manage-any')) return { deletedAt: null };
  return roleCan(viewer.role, 'job:read') ? { deletedAt: null, OR: [{ ownerId: viewer.id }, { billing: 'COMPANY' }] } : { deletedAt: null, ownerId: viewer.id };
}

/** As máquinas e as placas no render (ou no upscale) agora; a leitura da cena não conta (não usa placa). */
function workingOf(tasks: ReadonlyArray<{ readonly kind: string; readonly machineId: string | null; readonly history: ReadonlyArray<{ readonly gpus: number | null }> }>): JobRow['working'] {
  const rendering = tasks.filter((task) => task.kind !== 'PROBE' && task.machineId !== null);
  const machines = new Set(rendering.map((task) => task.machineId)).size;
  // Uma tentativa sem a conta das placas (de antes da 0.11.0) vale 1.
  const gpus = rendering.reduce((sum, task) => sum + Math.max(1, task.history[0]?.gpus ?? 1), 0);
  return workingLabel(machines, gpus);
}

/**
 * A barra dos jobs (16/10/2026, `sidebar-view.ts`): os ativos que quem olha vê, e os 10 últimos que
 * terminaram. Duas consultas pequenas, só o número, o nome e o status.
 */
export async function getJobsSidebar(ctx: Ctx): Promise<SidebarGroup[]> {
  const viewer = requireUser(ctx);
  const where = visibleJobsWhere(viewer);
  const select = { number: true, name: true, status: true } as const;
  const [active, recent] = await Promise.all([
    ctx.db.job.findMany({ where: { ...where, status: { in: [...ACTIVE_STATUSES] } }, orderBy: { number: 'desc' }, take: LIST_LIMIT, select }),
    ctx.db.job.findMany({ where: { ...where, status: { in: [...FINISHED_STATUSES] } }, orderBy: [{ finishedAt: { sort: 'desc', nulls: 'last' } }, { number: 'desc' }], take: RECENT_JOBS, select }),
  ]);
  return sidebarGroups(active, recent);
}

const LIST_SELECT = {
  id: true,
  number: true,
  name: true,
  ownerId: true,
  thumbKey: true,
  status: true,
  priority: true,
  frameList: true,
  frameCount: true,
  framesDone: true,
  submittedAt: true,
  probeAt: true,
  take: true,
  framesFromScene: true,
  billing: true,
  kind: true,
  _count: { select: { tasks: { where: { kind: 'PROBE', status: 'FAILED' } } } },
  owner: { select: { id: true, role: true, name: true, email: true } },
  // As placas de cada tarefa rodando: as da tentativa de agora (`gpus`, a pista da máquina).
  tasks: { where: { status: 'RUNNING' }, select: { kind: true, machineId: true, history: { where: { outcome: 'RUNNING' }, select: { gpus: true }, take: 1 } } },
  delivery: { select: { status: true, driveFolderUrl: true } },
} satisfies Prisma.JobSelect;

type ListedJob = Prisma.JobGetPayload<{ select: typeof LIST_SELECT }>;

/**
 * A lista de `/jobs` (e do `list_jobs` do MCP): os não terminados sempre, e os terminados aos poucos
 * (`limit`, padrão `LIST_PAGE`). Com `q` (3 caracteres ou mais), a busca de `search.ts` em TODOS os jobs que
 * a pessoa vê, os `limit` mais perto. `mine`: só os da pessoa.
 */
export async function listJobs(ctx: Ctx, input: unknown = {}): Promise<JobList> {
  const viewer = requireUser(ctx);
  const parsed = ListJobsInput.safeParse(input);
  const limit = (parsed.success ? parsed.data.limit : undefined) ?? LIST_PAGE;
  const raw = parsed.success ? (parsed.data.q ?? '') : '';
  const query = isSearching(raw) ? raw.trim() : null;
  const where: Prisma.JobWhereInput = parsed.success && parsed.data.mine === true ? { AND: [visibleJobsWhere(viewer), { ownerId: viewer.id }] } : visibleJobsWhere(viewer);

  let jobs: ListedJob[];
  let more: boolean;
  if (query !== null) {
    // Só o número, o nome e o dono de todos: leve, e a busca com erro de digitação roda aqui.
    const all = await ctx.db.job.findMany({ where, orderBy: { number: 'desc' }, select: { number: true, name: true, owner: { select: { name: true, email: true } } } });
    const hits = filterJobs(all.map((job) => ({ number: job.number, name: job.name, owner: job.owner.name ?? job.owner.email, mine: false })), query, false);
    const wanted = hits.slice(0, limit).map((hit) => hit.number);
    const found = await ctx.db.job.findMany({ where: { ...where, number: { in: wanted } }, select: LIST_SELECT });
    const byNumber = new Map(found.map((job) => [job.number, job]));
    jobs = wanted.flatMap((number) => byNumber.get(number) ?? []);
    more = hits.length > limit;
  } else {
    const [open, finished] = await Promise.all([
      ctx.db.job.findMany({ where: { ...where, status: { notIn: [...FINISHED_STATUSES] } }, orderBy: { number: 'desc' }, take: LIST_MAX, select: LIST_SELECT }),
      ctx.db.job.findMany({ where: { ...where, status: { in: [...FINISHED_STATUSES] } }, orderBy: { number: 'desc' }, take: limit + 1, select: LIST_SELECT }),
    ]);
    more = finished.length > limit;
    jobs = [...open, ...finished.slice(0, limit)].sort((a, b) => b.number - a.number);
  }
  return { rows: await listRows(ctx, viewer, jobs), active: jobs.some((job) => isMoving(job, job.tasks.length) || job.delivery?.status === 'DELIVERING'), more, limit, query };
}

/** As linhas da lista, a partir dos jobs lidos: a miniatura, o status, o que dá para fazer. */
async function listRows(ctx: Ctx, viewer: ReturnType<typeof requireUser>, jobs: readonly ListedJob[]): Promise<JobRow[]> {
  const thumbs = await Promise.all(jobs.map((job) => (canManageJob(viewer, job) ? imageUrl(ctx.storage, job.thumbKey) : null)));
  // O probe só dos rascunhos analisados (poucos): a textura que bloqueia e o "Current Frame".
  const analyzed = jobs.filter((job) => job.status === 'DRAFT' && job.probeAt !== null).map((job) => job.id);
  const probes = new Map(analyzed.length === 0 ? [] : (await ctx.db.job.findMany({ where: { id: { in: analyzed } }, select: { id: true, probe: true } })).map((row) => [row.id, row.probe]));
  // Quem aluga máquina escolhe "para quem" no formulário (marco 7): o rascunho dele não sai pela lista.
  const choosers = new Set<string>();
  for (const owner of new Map(jobs.filter((job) => analyzed.includes(job.id)).map((job) => [job.owner.id, job.owner])).values()) {
    if ((await billingChoiceFor(ctx, owner)) === 'choose') choosers.add(owner.id);
  }
  const rows = jobs.map((job, i): JobRow => {
    const analysis: AnalysisJob = { ...job, probeFailed: job._count.tasks > 0, probe: probes.get(job.id) ?? null, upscaling: job.tasks.some((task) => task.kind === 'UPSCALE') };
    const status = jobStatusView(analysis);
    return {
      number: job.number,
      name: job.name,
      thumbUrl: thumbs[i] ?? null,
      owner: job.owner.name ?? job.owner.email,
      statusLabel: status.label,
      tone: status.tone,
      progress: progressFraction(job.framesDone, job.frameCount),
      progressLabel: framesProgressLabel(job.framesDone, job.frameCount, job.kind === 'UPSCALE' || job.frameList !== null, job.kind === 'UPSCALE' ? 'image' : 'frame'),
      priority: job.priority,
      working: workingOf(job.tasks),
      submitted: ago(job.submittedAt, ctx.now),
      delivered: job.delivery?.status === 'DELIVERED',
      driveUrl: job.delivery?.driveFolderUrl ?? null,
      mine: job.ownerId === viewer.id,
      personal: job.billing === 'PERSONAL',
      canDelete: canManageJob(viewer, job) && canDeleteJob({ status: job.status, runningTasks: job.tasks.length, delivering: job.delivery?.status === 'DELIVERING' }),
      canPause: canManageJob(viewer, job) && canTakeAction('pause', { status: job.status, failedTasks: 0 }),
      canResume: canManageJob(viewer, job) && canTakeAction('resume', { status: job.status, failedTasks: 0 }),
      renderLabel: canManageJob(viewer, job) && !choosers.has(job.owner.id) ? renderLabelOf(analysis) : null,
      renderWarning: renderWarningOf(analysis),
    };
  });
  return rows;
}

// ─────────────────────────────── O detalhe ───────────────────────────────

export interface EventRow {
  readonly id: string;
  readonly message: string;
  /** A pessoa, a máquina, ou `Rende` (o worker). */
  readonly who: string;
  readonly when: string;
}

/** Um frame que já saiu (a imagem principal), na faixa do job. */
export interface FrameImage {
  readonly name: string;
  readonly frame: number | null;
  /** O link de leitura (PNG e JPEG, para o dono e o ADMIN), ou `null`: o EXR aparece só pelo nome. */
  readonly url: string | null;
}

export interface JobActions {
  readonly canManage: boolean;
  /** Renderizar o rascunho já analisado (14/10/2026): o rótulo diz quantos frames (`Render 331 frames`). */
  readonly submit: boolean;
  readonly renderLabel: string | null;
  /** O aviso da cena em "Current Frame" (sai um frame só). */
  readonly renderWarning: string | null;
  readonly pause: boolean;
  readonly resume: boolean;
  readonly cancel: boolean;
  readonly retry: boolean;
  readonly priority: boolean;
  /** Até onde a pessoa que olha pode subir a prioridade. */
  readonly priorityCeiling: number;
  /** O botão da entrega no Drive (`Deliver to Drive`, `Deliver again`, `Deliver saved frames`), ou `null`. */
  readonly deliver: string | null;
  /** "Delete" (marco 6): dono ou admin, com o job parado (`canDeleteJob`). */
  readonly delete: boolean;
  /** "Not Acme work" (marco 7): o admin, num job da empresa de quem aluga máquinas. */
  readonly notCompanyWork: boolean;
  /** "Render again" (marco 6), já preenchido, ou `null` (rascunho, ou job sem cena no R2). Todo mundo logado. */
  readonly again: AgainDefaults | null;
  /** "Download scene" (15/10/2026): quem vê o job baixa a cena como subiu (`/api/jobs/:n/scene`). */
  readonly downloadScene: boolean;
}

/** O formulário do "Render again", preenchido com o job de antes. */
export interface AgainDefaults {
  readonly name: string;
  /** Os frames do job de antes (vazio: ele nunca teve; a pessoa digita). */
  readonly frames: string;
  /** A do job, até o teto de quem olha. */
  readonly priority: number;
  readonly priorityCeiling: number;
  /** A receita do job novo (21/12/2026): a do job de antes, se quem olha pode usar; senão, o Redshift. */
  readonly recipe: string;
  /** As receitas que quem olha pode usar: com mais de uma, o diálogo mostra o seletor "Renderer". */
  readonly renderers: readonly RecipeChoice[];
}

export interface JobDetail {
  readonly number: number;
  /** Marco 10: o job de render, ou o avulso de upscale (um zip de imagens). */
  readonly kind: 'RENDER' | 'UPSCALE';
  /** O renderizador (21/12/2026): a receita e a versão em que o job nasceu. */
  readonly renderer: { readonly id: string; readonly name: string; readonly version: number };
  /** `2× (Remacri)`, ou `null`: sem upscale. */
  readonly upscale: string | null;
  readonly name: string;
  readonly owner: string;
  readonly status: JobStatus;
  readonly statusLabel: string;
  readonly tone: Tone;
  readonly priority: number;
  readonly sceneFile: string;
  readonly take: string | null;
  /** Job pessoal de um locador (marco 7): roda só nas máquinas dele, e a empresa não paga. */
  readonly personal: boolean;
  /** O preview do `.c4d` (só para o dono e o ADMIN), ou `null`. */
  readonly thumbUrl: string | null;
  /** As imagens dos frames que já saíram, na ordem dos frames: o visor anda por elas (← e →). */
  readonly images: readonly FrameImage[];
  /** Quantos frames saíram ao todo. */
  readonly imageCount: number;
  /**
   * Há quanto tempo renderiza (marco 8): `{ label: 'Rendering for', value: '3 h 12 min' }`, ou
   * `Render time` no job que acabou. `null`: ainda não começou.
   */
  readonly renderTime: { readonly label: string; readonly value: string } | null;
  /** A lista única (marco 8): cada tarefa com os frames dela, o tempo de cada um e a conta do job. */
  readonly framesView: FramesView;
  /** A grade das tarefas (16/10/2026, o desenho da 0.12.1): uma peça por tarefa. */
  readonly tiles: readonly TaskTile[];
  /** Os cards dos frames que chegaram por último, com o tempo de cada um. */
  readonly cards: readonly FrameCard[];
  /** "Download rendered frames" (marco 8, quem vê o job): quantos arquivos e quanto pesam. `null`: nada no R2 ainda. */
  readonly download: { readonly files: number; readonly size: string } | null;
  /** O rascunho: o formulário de envio mora em `/jobs/new?draft=12`. */
  readonly draft: boolean;
  /** O job urgente: `2 machines making room` enquanto outras tarefas cedem para ele (marco 5), ou `null`. */
  readonly makingRoom: string | null;
  /** `1-240`, ou `From the scene` enquanto o probe não leu. */
  readonly frames: string;
  readonly frameCount: number;
  readonly progress: number;
  readonly progressLabel: string;
  readonly tasksSummary: string;
  readonly submitted: string;
  readonly deadline: string | null;
  /**
   * O projeto do Planner (marco 12): o nome e o prazo do render, e (para o dono e o admin, com o Planner copiado)
   * a lista para trocar. `null` em `name`: sem projeto.
   */
  readonly planner: { readonly code: string | null; readonly name: string | null; readonly deadline: string | null; readonly choices: readonly { readonly code: string; readonly name: string }[] | null };
  readonly probe: ProbeSummary | null;
  /** A entrega no Drive (0.9.0), ou `null` se nunca foi pedida. */
  readonly delivery: DeliveryView | null;
  readonly events: readonly EventRow[];
  readonly actions: JobActions;
  /** O job anda: a tela se atualiza a cada 5 s. */
  readonly active: boolean;
}

export const GetJobInput = z.object({ number: z.coerce.number().int().positive().max(2_147_483_647) });

/** Quantos eventos a tela mostra. */
const EVENTS_SHOWN = 30;

/** As saídas que são a imagem principal: as da raiz da pasta do job. */
const MAIN_IMAGES = { NOT: { name: { contains: '/' } } } as const;

const DEADLINE = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: FARM_TIME_ZONE });

/**
 * Há quanto tempo o job renderiza (marco 8): do primeiro render ao fim; rodando, até agora. Pausado,
 * conta só até a pausa não dá para saber — diz quando começou.
 */
function renderTime(job: { readonly status: JobStatus; readonly startedAt: Date | null; readonly finishedAt: Date | null }, now: Date): { readonly label: string; readonly value: string } | null {
  if (job.startedAt === null) return null;
  if (job.finishedAt !== null) return { label: 'Render time', value: formatDuration((job.finishedAt.getTime() - job.startedAt.getTime()) / 1000) };
  if (job.status === 'PAUSED') return { label: 'Started', value: `${formatDuration((now.getTime() - job.startedAt.getTime()) / 1000)} ago` };
  return { label: 'Rendering for', value: formatDuration((now.getTime() - job.startedAt.getTime()) / 1000) };
}

/** O job pelo número, para a tela; `null` quando não existe (a tela devolve 404). */
export async function getJobDetail(ctx: Ctx, input: unknown): Promise<JobDetail | null> {
  const viewer = requireUser(ctx);
  // Um número que não é número (`/jobs/abc`) é um job que não existe: a tela mostra o 404.
  const parsed = GetJobInput.safeParse(input);
  if (!parsed.success) return null;
  const job = await ctx.db.job.findUnique({
    where: { number: parsed.data.number, deletedAt: null },
    include: {
      owner: { select: { id: true, role: true, name: true, email: true } },
      recipe: { select: { id: true, name: true, access: true } },
      tasks: {
        orderBy: { index: 'asc' },
        include: {
          machine: { select: { name: true } },
          history: { orderBy: { startedAt: 'asc' }, select: { machine: { select: { name: true } }, lane: true, startedAt: true, finishedAt: true, outcome: true, timings: true } },
        },
      },
      events: {
        // Mesmo instante (criar e mandar na mesma transação): o id (cuid, crescente) desempata.
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: EVENTS_SHOWN,
        include: { actorUser: { select: { name: true, email: true } }, machine: { select: { name: true } } },
      },
      // As imagens principais (na raiz da pasta do job; os AOVs moram em `AOV/`), uma por frame na lista.
      outputs: { where: { ...MAIN_IMAGES, frame: { not: null } }, orderBy: [{ frame: 'asc' }, { name: 'asc' }], select: { id: true, name: true, frame: true, key: true, createdAt: true } },
      renderedFrames: { select: { frame: true, seconds: true, lane: true, finishedAt: true, machine: { select: { name: true } } } },
      _count: { select: { outputs: { where: MAIN_IMAGES }, yieldingTasks: { where: { status: 'RUNNING', yieldRequestedAt: { not: null } } } } },
      delivery: true,
    },
  });
  // O job pessoal de outra pessoa não existe para quem olha (marco 7): 404, como um número errado.
  if (job === null || !canSeeJob(viewer, job)) return null;
  const stored = await ctx.db.outputFile.aggregate({ where: { jobId: job.id, key: { not: null } }, _count: { _all: true }, _sum: { bytes: true } });
  const storedFiles = stored._count._all;
  const farm = farmOf();
  const ownerRents = farm.rentals && job.billing === 'COMPANY' && roleCan(viewer.role, 'job:manage-any') && (await ctx.db.machine.count({ where: { ownerId: job.ownerId } })) > 0;
  const delivery = job.delivery === null ? null : deliveryView(job.delivery, ctx.now, ago);

  const failedTasks = job.tasks.filter((task) => task.status === 'FAILED').length;
  const manage = canManageJob(viewer, job);
  const project = job.plannerProject === null ? null : await ctx.db.plannerProject.findUnique({ where: { code: job.plannerProject }, select: { name: true, renderDeadline: true, deadlineLabel: true } });
  const choices = manage && job.kind === 'RENDER' ? await plannerChoices(ctx) : [];
  // Uma imagem por frame (a que o navegador mostra, quando há), com o link para quem vê as imagens.
  const perFrame = new Map<number, (typeof job.outputs)[number]>();
  for (const output of job.outputs) {
    const known = perFrame.get(output.frame as number);
    if (known === undefined || (!isBrowserImage(known.name) && isBrowserImage(output.name))) perFrame.set(output.frame as number, output);
  }
  const frameImages = await Promise.all(
    [...perFrame.values()].map(async (output) => ({
      frame: output.frame as number,
      name: output.name,
      url: manage && isBrowserImage(output.name) ? await imageUrl(ctx.storage, output.key) : null,
      // O card mostra a miniatura (16/10/2026): o PNG inteiro só no visor.
      preview: manage && isBrowserImage(output.name) && output.key !== null && ctx.storage !== undefined ? previewPath(job.number, output.id) : null,
      createdAt: output.createdAt,
    })),
  );
  const images: FrameImage[] = frameImages.filter((image) => image.url !== null).map((image) => ({ name: image.name, frame: image.frame, url: image.url }));
  const framesView = buildFramesView({
    tasks: job.tasks.map((task) => ({
      ...task,
      attempts: task.history.map((attempt) => ({ ...attempt, machine: attempt.machine.name })),
    })),
    rendered: job.renderedFrames.map((row) => ({ ...row, machine: row.machine?.name ?? null })),
    images: frameImages,
    now: ctx.now,
    lanes: job.tasks.some((task) => task.history.some((attempt) => attempt.lane > 0)),
    standalone: job.kind === 'UPSCALE',
  });
  const can = (action: 'submit' | 'pause' | 'resume' | 'cancel' | 'retry'): boolean => manage && canTakeAction(action, { status: job.status, failedTasks });
  const known = job.kind === 'UPSCALE' || job.frameList !== null;
  const analysis: AnalysisJob = {
    ...job,
    probeFailed: job.tasks.some((task) => task.kind === 'PROBE' && task.status === 'FAILED'),
    upscaling: job.tasks.some((task) => task.kind === 'UPSCALE' && task.status === 'RUNNING'),
  };
  const status = jobStatusView(analysis);
  // Quem aluga máquina escolhe "para quem" no formulário (marco 7): o rascunho dele sai por lá.
  const renderLabel = manage && job.status === 'DRAFT' && (await billingChoiceFor(ctx, job.owner)) !== 'choose' ? renderLabelOf(analysis) : null;
  return {
    number: job.number,
    kind: job.kind,
    renderer: { id: job.recipe.id, name: job.recipe.name, version: job.recipeVersion },
    upscale: upscaleLabel(job.upscale),
    name: job.name,
    owner: job.owner.name ?? job.owner.email,
    status: job.status,
    statusLabel: status.label,
    tone: status.tone,
    priority: job.priority,
    sceneFile: job.sceneFile,
    take: job.take,
    personal: job.billing === 'PERSONAL',
    thumbUrl: manage ? await imageUrl(ctx.storage, job.thumbKey) : null,
    images,
    imageCount: perFrame.size,
    renderTime: renderTime(job, ctx.now),
    framesView,
    tiles: taskTiles(framesView),
    cards: frameCards(framesView, frameImages.map((image) => ({ ...image, url: image.preview }))),
    download: storedFiles > 0 ? { files: storedFiles, size: formatBytes(Number(stored._sum.bytes ?? 0)) } : null,
    draft: job.status === 'DRAFT',
    makingRoom: job._count.yieldingTasks === 0 ? null : `${plural(job._count.yieldingTasks, 'machine')} making room`,
    frames: job.kind === 'UPSCALE' ? plural(job.frameCount, 'image') : (job.frameList ?? (job.probeAt === null ? 'After the analysis' : 'From the scene')),
    frameCount: job.frameCount,
    progress: progressFraction(job.framesDone, job.frameCount),
    progressLabel: framesProgressLabel(job.framesDone, job.frameCount, known, job.kind === 'UPSCALE' ? 'image' : 'frame'),
    tasksSummary: `${job.tasksDone} / ${plural(job.tasksTotal, 'task')} done${job.tasksFailed > 0 ? ` · ${job.tasksFailed} failed` : ''}`,
    submitted: job.submittedAt === null ? 'Not sent yet' : ago(job.submittedAt, ctx.now),
    deadline: job.deadline === null ? null : DEADLINE.format(job.deadline),
    planner: {
      code: job.plannerProject,
      name: project?.name ?? null,
      deadline: project?.renderDeadline == null ? null : `render by ${DEADLINE.format(project.renderDeadline)}${project.deadlineLabel === null ? '' : ` (${project.deadlineLabel})`}`,
      choices: choices.length === 0 ? null : choices.map((choice) => ({ code: choice.code, name: choice.name })),
    },
    probe: summarizeProbe(job.probe, job.take),
    delivery,
    events: job.events.map((event) => ({
      id: event.id,
      message: event.message,
      who: event.actorUser?.name ?? event.actorUser?.email ?? event.machine?.name ?? 'Rende',
      when: ago(event.createdAt, ctx.now),
    })),
    actions: {
      canManage: manage,
      submit: can('submit') && renderLabel !== null,
      renderLabel,
      renderWarning: renderWarningOf(analysis),
      pause: can('pause'),
      resume: can('resume'),
      cancel: can('cancel'),
      retry: can('retry'),
      priority: manage && canEditPriority(job.status),
      priorityCeiling: priorityCeiling(viewer.role),
      deliver: !farm.drive ? null : deliverAction({ manage, jobStatus: job.status, storedFiles, delivery: job.delivery }),
      notCompanyWork: ownerRents,
      downloadScene: hasBucketScene(job.sceneKey),
      delete:
        manage &&
        canDeleteJob({ status: job.status, runningTasks: job.tasks.filter((task) => task.status === 'RUNNING').length, delivering: job.delivery?.status === 'DELIVERING' }),
      again:
        job.status === 'DRAFT' || job.sceneKey === null || job.kind === 'UPSCALE'
          ? null
          : {
              name: job.name,
              frames: job.frameList ?? '',
              priority: Math.min(job.priority, priorityCeiling(viewer.role)),
              priorityCeiling: priorityCeiling(viewer.role),
              recipe: canUseRecipe(viewer, job.recipe) ? job.recipe.id : DEFAULT_RECIPE,
              renderers: await usableRecipes(ctx),
            },
    },
    active: isMoving(job, job.tasks.filter((task) => task.status === 'RUNNING').length) || delivery?.active === true,
  };
}
