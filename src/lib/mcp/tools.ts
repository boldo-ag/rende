/**
 * AS FERRAMENTAS DO MCP DO RENDE (16/10/2026, o desenho de outro app nosso) — o que o Claude pode perguntar e fazer.
 *
 *   ler (`rende:read`)     whoami, list_jobs, get_job, list_machines, cloud_options, cloud_machine_progress,
 *                          cloud_costs, recipe_guide, list_recipes, get_recipe, validate_recipe, test_result
 *   mexer (`rende:write`)  pause_job, resume_job, set_job_priority, render_again,
 *                          turn_on_cloud_machine, shut_down_cloud_machine, test_recipe, save_recipe,
 *                          set_recipe_access
 *
 * As receitas (21/12/2026, etapa 4 de notas internas): o `recipe_guide` ensina o Claude a montar
 * um renderizador; o `test_recipe` roda numa máquina escolhida e o `test_result` devolve o que saiu, com a
 * miniatura do frame (uma imagem no resultado da ferramenta).
 *
 * Cada ferramenta chama a MESMA regra do painel (`src/lib/jobs`, `src/lib/machines`, `src/lib/cloud`), com a
 * pessoa de quem chama: a regra confere o papel (só o admin liga máquina na nuvem; a artista mexe só nos jobs
 * dela). O escopo do token (o da Conta) só tira poder; o token pessoal pode tudo que o dono pode.
 *
 * O `Ctx` vem POR CHAMADA (a fábrica): no HTTP várias pessoas dividem o processo.
 *
 * O que NÃO está aqui, de propósito: mandar cena nova (o upload é no painel), cancelar e apagar job (sem volta),
 * e mexer nas torres.
 *
 * As `description` são lidas por um modelo: inglês, dizendo o que volta e quando usar.
 */

import { randomUUID } from 'node:crypto';

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import { CLOUD_MODELS, DEFAULT_PRODUCT, formatUsd, pickProduct, productLabel, productName, suggestCloudName } from '@/lib/cloud/catalog';
import { cloudsFromEnv } from '@/lib/cloud/env';
import { CLOUD_PROVIDER_LABEL } from '@/lib/cloud/provider';
import { addCloudMachine, cloudOptions, cloudProgress, shutDownCloudMachine, takenNames } from '@/lib/cloud/vms';
import { requireUser, type Ctx } from '@/lib/ctx';
import { ConflictError, NotFoundError } from '@/lib/errors';
import { renderAgain, runJobAction, setJobPriority } from '@/lib/jobs/commands';
import { getJobDetail, listJobs } from '@/lib/jobs/read';
import { listMachines } from '@/lib/machines/read';
import { recipeGuide } from '@/lib/recipes/guide';
import { DEFAULT_RECIPE } from '@/lib/recipes/ids';
import { getRecipe, listRecipes, saveRecipe, setRecipeAccess } from '@/lib/recipes/manage';
import { getRecipeTest, recipeTestPreview, startRecipeTest } from '@/lib/recipes/tests';
import { validateRecipe } from '@/lib/recipes/validate';
import { cloudReport } from '@/lib/reports/cloud';

import type { McpCaller } from './caller';
import { checkMcpQuota, type McpQuota } from './quota';
import { cloudCostsView, cloudOptionsView, cloudProgressView, isActiveJob, jobDetailView, jobRowView, machinesView } from './views';

/** Um resultado com uma imagem ao lado do JSON (a miniatura do teste de receita). */
const IMAGE = Symbol('image');
interface WithImage {
  readonly data: unknown;
  readonly [IMAGE]: { readonly data: string; readonly mimeType: string };
}

function withImage(data: unknown, image: Uint8Array | null): unknown {
  return image === null ? data : ({ data, [IMAGE]: { data: Buffer.from(image).toString('base64'), mimeType: 'image/webp' } } satisfies WithImage);
}

function hasImage(out: unknown): out is WithImage {
  return typeof out === 'object' && out !== null && IMAGE in out;
}

/** O argumento passa por dois portões: o SDK valida contra o `input`, e a regra revalida com o schema dela. */
type ToolArgs = never;

const JobNumber = z.number().int().positive().describe('The job number, like 25 (the # in the Jobs list).');

// ─────────────────────────────── A nuvem pelo chat ───────────────────────────────

/** A máquina da nuvem pelo nome (sem caixa). */
async function cloudMachineByName(ctx: Ctx, name: string): Promise<{ id: string; name: string }> {
  const machine = await ctx.db.machine.findFirst({ where: { name: { equals: name.trim(), mode: 'insensitive' }, kind: 'CLOUD', removedAt: null }, select: { id: true, name: true } });
  if (machine === null) throw new NotFoundError('Cloud machine', name, { hint: 'list_machines shows the cloud machines.' });
  return machine;
}

/** `RTX 6000 Ada`, `6000 ada`, `ada`, `l40s`… → o modelo do catálogo. */
function modelFor(gpu: string): (typeof CLOUD_MODELS)[number] | undefined {
  const wanted = gpu.toLowerCase().replace(/[^a-z0-9]/gu, '');
  return CLOUD_MODELS.find((model) => model.id === wanted || model.label.toLowerCase().replace(/[^a-z0-9]/gu, '') === wanted) ?? CLOUD_MODELS.find((model) => model.label.toLowerCase().replace(/[^a-z0-9]/gu, '').includes(wanted));
}

interface TurnOnArgs {
  readonly name?: string;
  readonly gpu?: string;
  readonly gpus?: number;
  readonly product?: string;
  readonly provider?: 'massed' | 'shadeform';
  readonly idleShutdown?: boolean;
  readonly renderers?: readonly string[];
}

/**
 * Ligar pelo chat: o que a pessoa pediu, EXATO (a placa em falta é recusada, com o que tem: gastar dinheiro com
 * outra placa sem ela ver o preço não é com o chat); sem placa pedida, a da última vez da máquina (ou a padrão),
 * e a mais parecida se ela está em falta — e a resposta diz qual foi. O provedor: o pedido; sem ele, o da última
 * vez da máquina (ou o padrão).
 */
async function turnOnCloud(ctx: Ctx, args: TurnOnArgs) {
  const clouds = cloudsFromEnv();
  const name = (args.name?.trim() || suggestCloudName(await takenNames(ctx))).toUpperCase();
  const last = await ctx.db.cloudVm.findFirst({ where: { machine: { name: { equals: name, mode: 'insensitive' } } }, orderBy: { createdAt: 'desc' }, select: { product: true, provider: true, recipes: true } });
  const options = await cloudOptions(ctx, clouds, process.env, args.provider ?? last?.provider ?? null);
  if (options.unavailable !== null) throw new ConflictError('CLOUD_UNAVAILABLE', options.unavailable);
  if (args.provider !== undefined && options.provider !== args.provider) throw new ConflictError('CLOUD_NOT_SET_UP', `${CLOUD_PROVIDER_LABEL[args.provider]} is not set up on this server.`);
  const seller = options.provider === null ? 'The cloud' : (CLOUD_PROVIDER_LABEL[options.provider] ?? options.provider);
  const sizes = options.models.flatMap((model) => model.sizes);
  let product: string;
  let picked: string | null = null;
  if (args.product !== undefined || args.gpu !== undefined) {
    let wanted = args.product ?? null;
    if (wanted === null) {
      const model = modelFor(args.gpu ?? '');
      if (model === undefined) throw new ConflictError('CLOUD_GPU_UNKNOWN', `"${args.gpu ?? ''}" is not one of the GPUs Rende offers.`, { hint: `Use one of: ${CLOUD_MODELS.map((item) => item.label).join(', ')}.` });
      wanted = productName(model.suffix, args.gpus ?? 4);
    }
    const size = sizes.find((item) => item.product === wanted);
    if (size === undefined || size.cents === null || size.available === 0) {
      const free = sizes.filter((item) => item.available > 0 && item.cents !== null).slice(0, 6).map((item) => `${productLabel(item.product) ?? item.product} (${formatUsd(item.cents ?? 0)}/h)`);
      throw new ConflictError('CLOUD_OUT_OF_STOCK', `${seller} has no ${productLabel(wanted) ?? wanted} free right now.`, { hint: free.length === 0 ? 'Nothing is free right now: try again in a few minutes.' : `Free now: ${free.join(', ')}.` });
    }
    product = wanted;
  } else {
    const wanted = last?.product ?? DEFAULT_PRODUCT;
    const chosen = pickProduct(options.models, wanted);
    if (chosen === null) throw new ConflictError('CLOUD_OUT_OF_STOCK', `${seller} has none of the render GPUs free right now.`, { hint: 'Try again in a few minutes.' });
    product = chosen;
    if (chosen !== wanted) picked = `${productLabel(wanted) ?? wanted} is out of stock, so it picked ${productLabel(chosen) ?? chosen}.`;
  }
  // Os renderizadores: os pedidos; sem eles, os da última vez que ainda se instalam, ou o Redshift.
  const again = (last?.recipes ?? []).filter((id) => options.renderers.some((item) => item.id === id));
  const recipes = args.renderers ?? (again.length > 0 ? again : [DEFAULT_RECIPE]);
  const names = options.renderers.filter((item) => recipes.includes(item.id));
  const maxon = names.some((item) => item.maxonLicense);
  const added = await addCloudMachine(ctx, clouds, { name, product, recipes: [...recipes], ...(options.provider === null ? {} : { provider: options.provider }), idleShutdown: args.idleShutdown ?? true });
  const cents = sizes.find((item) => item.product === product)?.cents ?? 0;
  return {
    name: added.name,
    gpu: productLabel(product),
    provider: seller,
    perHour: formatUsd(cents),
    shutsDownWhenIdle30min: args.idleShutdown ?? true,
    ...(picked === null ? {} : { picked }),
    renderers: names.map((item) => item.name),
    next: `It is setting up: ${names.map((item) => item.name).join(', ')},${maxon ? ' the Maxon license' : ''} and the agent, about 5 minutes. Ask cloud_machine_progress with the name to follow the steps.`,
  };
}

async function progressOf(ctx: Ctx, name: string) {
  const machine = await cloudMachineByName(ctx, name);
  const vm = await ctx.db.cloudVm.findFirst({ where: { machineId: machine.id }, orderBy: { createdAt: 'desc' }, select: { id: true } });
  if (vm === null) throw new NotFoundError('Cloud machine', name, { hint: 'It was never turned on from Rende.' });
  return cloudProgressView(await cloudProgress(ctx, vm.id));
}

// ─────────────────────────────── A tabela ───────────────────────────────

const TOOLS = {
  whoami: {
    scope: 'rende:read',
    description: 'Who this connection acts as in Rende: email and role (ADMIN, ARTIST or LESSOR). Admins can turn cloud machines on and off; artists act on their own jobs.',
    input: {},
    run: (ctx: Ctx) => {
      const user = requireUser(ctx);
      return Promise.resolve({ email: user.email, role: user.role });
    },
  },
  list_jobs: {
    scope: 'rende:read',
    description:
      'The render jobs you can see, newest first: number, name, owner, status (Draft, Analyzing, Ready to render, Queued, Rendering, Upscaling, Paused, Done, Failed, Canceled), progress ("120 / 241 frames"), priority (0-100; 76 and up is urgent: other jobs make room at the end of their frame), how many machines and GPUs work on it now, when it was sent and whether it went to Drive. By default only the active ones (not Done, Failed or Canceled); which: "all" for everything (the last 200). q filters by name.',
    input: { which: z.enum(['active', 'all']).optional(), q: z.string().optional() },
    run: async (ctx: Ctx, args: ToolArgs) => {
      const { which, q } = args as unknown as { which?: 'active' | 'all'; q?: string };
      const words = (q ?? '').toLowerCase().split(/\s+/u).filter((word) => word !== '');
      const rows = (await listJobs(ctx, { limit: which === 'all' ? 200 : 1 })).rows.filter((row) => (which === 'all' || isActiveJob(row)) && words.every((word) => row.name.toLowerCase().includes(word)));
      return { jobs: rows.map(jobRowView), count: rows.length };
    },
  },
  get_job: {
    scope: 'rende:read',
    description:
      'One job in detail: status, frames and progress, render time, the frame times (average and slowest), what renders now (task, machine and GPU, percent), the tasks that failed and why, the scene check (resolution, missing textures), the Drive delivery, the recent activity, and what you can do with it (pause, resume, priority, render again).',
    input: { number: JobNumber },
    run: async (ctx: Ctx, args: ToolArgs) => {
      const { number } = args as unknown as { number: number };
      const job = await getJobDetail(ctx, { number });
      if (job === null) throw new NotFoundError('Job', `#${number}`, { hint: 'list_jobs shows the jobs you can see.' });
      return jobDetailView(job);
    },
  },
  list_machines: {
    scope: 'rende:read',
    description:
      'The render machines: towers, Macs and cloud machines, with status (Idle, Rendering, Offline, Disabled; cloud: Setting up 2/4, Shutting down, Off), what each renders now (job and frames), GPUs, agent version, Cinema 4D and Redshift versions (a job never mixes two Redshift versions), last heard, and whether it takes jobs. Admins also see the price and cost of each cloud machine and "cloudNow" (machines on, US$ per hour, US$ today).',
    input: {},
    run: async (ctx: Ctx) => machinesView(await listMachines(ctx)),
  },
  cloud_options: {
    scope: 'rende:read',
    description:
      'Admins only: what one cloud provider has right now for a cloud render machine — each GPU (RTX 6000 Ada is the best cost per frame; RTX PRO 6000 only for scenes over 48 GB; A6000 is slower) in 1, 2, 4 or 8 GPUs, with the price per hour and how many are free; how many cloud machines are on and the limit; the name Rende would give; the renderers a machine can install, and which need a Maxon license. provider: "massed" or "shadeform" (default: the first one set up, Massed); the answer lists the providers and says which one it shows, so ask both to compare. Use before turn_on_cloud_machine to tell the person the price.',
    input: { provider: z.enum(['massed', 'shadeform']).optional() },
    run: async (ctx: Ctx, args: ToolArgs) => cloudOptionsView(await cloudOptions(ctx, cloudsFromEnv(), process.env, (args as { provider?: string }).provider ?? null)),
  },
  cloud_machine_progress: {
    scope: 'rende:read',
    description: 'Admins only: where a cloud machine is — the setup steps (creating the VM, installing the renderers, the Maxon license when Cinema 4D is one of them, starting the agent) or the shutdown steps, with the time of each, the price and what it cost so far. Pass its name, like CLOUD-01.',
    input: { name: z.string() },
    run: async (ctx: Ctx, args: ToolArgs) => progressOf(ctx, (args as unknown as { name: string }).name),
  },
  cloud_costs: {
    scope: 'rende:read',
    description:
      'Admins only: what the cloud machines cost in a month (the time zone of the farm) and which ones are worth it — to decide when to turn cloud machines on and when another tower pays off. Returns: totals (US$ and R$ at 5.30, VMs, hours on, frames, the share of paid GPU time that was rendering, US$ paid with GPUs idle or setting up, VMs that never rendered, the real cost per GPU-hour), spend per day, each machine type (spent, rendering %, speed per GPU vs one RTX 6000 Ada measured on jobs that ran on both, real cost per GPU-hour adjusted to that speed, and a verdict), the rented tower to compare (R$ per GPU-hour, speed, real cost), cloud vs towers (the month in rented towers, the same work on towers, the break-even cloud GPU-hours per month), the machines on now, and each VM. month like "2026-10" (default: this month); provider "all", "massed" or "shadeform". Costs are estimates from the price per hour: the bill is the provider\'s.',
    input: { month: z.string().regex(/^\d{4}-\d{2}$/u).optional(), provider: z.enum(['all', 'massed', 'shadeform']).optional() },
    run: async (ctx: Ctx, args: ToolArgs) => cloudCostsView(await cloudReport(ctx, args)),
  },
  recipe_guide: {
    scope: 'rende:read',
    description:
      'Read this FIRST when someone wants to render with a program the Rende does not run yet (Blender, Houdini, Arnold, V-Ray, another Cinema 4D engine) or to change how one renders. It teaches the renderer recipe: the YAML format, the placeholders, the adapters, how to test it on a machine and save it, tips for each program, and the recipes on this farm.',
    input: {},
    run: async (ctx: Ctx) => recipeGuide(await listRecipes(ctx)),
  },
  list_recipes: {
    scope: 'rende:read',
    description:
      'The renderers (recipes) of this farm: id, name, adapter, access (OFF, ADMINS or EVERYONE: who can send jobs with it), the newest version and how many versions. Admins also see the machines with a switch for each one (on or off) and whether that agent says it has the program.',
    input: {},
    run: async (ctx: Ctx) => ({ recipes: await listRecipes(ctx) }),
  },
  get_recipe: {
    scope: 'rende:read',
    description: 'One renderer recipe: the YAML of a version (default: the newest), who can use it and the list of versions with who saved each. Start a new recipe from the closest one.',
    input: { recipe: z.string().describe('The recipe id, like "c4d-redshift".'), version: z.number().int().min(1).optional() },
    run: async (ctx: Ctx, args: ToolArgs) => getRecipe(ctx, args),
  },
  validate_recipe: {
    scope: 'rende:read',
    description:
      'Check a renderer recipe (YAML) without saving or running it. A recipe tells the Rende how to find a render program on a machine (detect), how to render ONE frame (render), how to read its log (log: frame_started, progress, frame_done, error, warning, no_license, node_error), where the frames land (outputs) and, optionally, how to install it on a Linux cloud machine (install.linux). adapter is "c4d" (Cinema 4D: the Rende builds the Commandline itself), "blender" or "command" (any command line renderer). Commands are lists of arguments with placeholders like {exe} {scene} {frame} {out_dir} {out_base} {gpus}; a list inside the list is a group left out when a placeholder in it is empty, like ["--take", "{take}"]. Returns ok, errors (what stops the recipe from working, each with the field path and the line) and warnings (what works but is missing). Fix every error and call it again until ok is true. The recipes that come with the Rende (c4d-redshift, blender-cycles) are good examples.',
    input: { yaml: z.string().max(70_000).describe('The whole recipe file, in YAML.') },
    run: async (_ctx: Ctx, args: ToolArgs) => {
      const out = validateRecipe((args as unknown as { yaml: string }).yaml);
      return { ok: out.ok, errors: out.errors, warnings: out.warnings, recipe: out.recipe === null ? null : { id: out.recipe.id, name: out.recipe.name, version: out.recipe.version, adapter: out.recipe.adapter } };
    },
  },
  test_result: {
    scope: 'rende:read',
    description:
      'Admins only: where a recipe test is and what it found. status: QUEUED (the machine picks it up between two tasks), RUNNING, PASSED, FAILED or EXPIRED (nobody picked it up, or the machine stopped). summary is one sentence. result: passed, reason, recipeErrors, detect (found, exe, version, looked), render (the exact command, exit code, seconds), matches (the log lines that matched each log pattern), outputs (the files, the expected pattern, how many matched) and logTail. With a rendered frame, a small picture of it comes too. Ask again every minute or so while QUEUED or RUNNING.',
    input: { id: z.string().describe('The test id that test_recipe returned.') },
    run: async (ctx: Ctx, args: ToolArgs) => {
      const id = (args as unknown as { id: string }).id;
      const view = await getRecipeTest(ctx, id);
      const done = view.status === 'PASSED' || view.status === 'FAILED';
      return withImage(view, done && view.hasPreview ? await recipeTestPreview(ctx, id).catch(() => null) : null);
    },
  },
  pause_job: {
    writes: true,
    scope: 'rende:write',
    description: 'Pause a job: no new frame starts, and the frames rendering now finish (nothing is lost). Your own jobs, or any if you are an admin.',
    input: { number: JobNumber },
    run: (ctx: Ctx, args: ToolArgs) => runJobAction(ctx, { number: (args as unknown as { number: number }).number, action: 'pause' }),
  },
  resume_job: {
    writes: true,
    scope: 'rende:write',
    description: 'Resume a paused job: its frames go back to the queue.',
    input: { number: JobNumber },
    run: (ctx: Ctx, args: ToolArgs) => runJobAction(ctx, { number: (args as unknown as { number: number }).number, action: 'resume' }),
  },
  set_job_priority: {
    writes: true,
    scope: 'rende:write',
    description: 'Change the priority of a job (0-100; higher goes first). 76 and up is urgent: machines on other jobs make room at the end of their current frame. Artists can go up to the ceiling get_job shows; admins up to 100.',
    input: { number: JobNumber, priority: z.number().int().min(0).max(100) },
    run: (ctx: Ctx, args: ToolArgs) => setJobPriority(ctx, args),
  },
  render_again: {
    writes: true,
    scope: 'rende:write',
    description:
      'A new job that renders the same scene of a job again (no upload), sent to the farm right away. frames like "1-100" or "72-79,98-110,120" (default: the frames of the old job); name (default: the old name); priority (default: the old one); recipe, the renderer (like "c4d-redshift" or "blender-cycles"; default: the one of the old job, if you can use it, or Redshift). Returns the new job number.',
    input: { number: JobNumber, frames: z.string().optional(), name: z.string().optional(), priority: z.number().int().min(0).max(100).optional(), recipe: z.string().optional() },
    run: (ctx: Ctx, args: ToolArgs) => renderAgain(ctx, args),
  },
  turn_on_cloud_machine: {
    writes: true,
    scope: 'rende:write',
    description:
      'Admins only, and it COSTS MONEY (US$ per hour, see cloud_options): turn on a cloud render machine. It installs the renderers, takes a Maxon license if one of them is Cinema 4D, and starts the agent by itself (about 5 to 10 minutes), then takes jobs. renderers: the recipe ids to install, like ["blender-cycles"] (cloud_options lists them; default: the ones of the last time of that machine, or c4d-redshift). A machine with only Blender uses no Maxon license. With Cinema 4D, turning it on accepts the terms of Maxon (https://www.maxon.net/en/legal/eula): tell the person. gpu ("RTX 6000 Ada", "L40S", "L40", "RTX 5090", "RTX 4090", "RTX PRO 4500", "RTX PRO 6000", "RTX A6000") and gpus (1, 2, 4 or 8; default 4), or product (like gpu_4x_l40). If you name the GPU and none is free, it refuses and lists what is free. Without a GPU it uses the last one of that machine (or 4× RTX 6000 Ada), or the closest one free, and says so. provider: "massed" or "shadeform" (default: the one of the last time of that machine, or Massed); each provider has its own stock (cloud_options). name: a cloud machine to turn on again (like CLOUD-01), or a new name (default: a free one). idleShutdown (default true): it shuts down by itself after 15 minutes with nothing to render.',
    input: {
      name: z.string().optional(),
      gpu: z.string().optional(),
      gpus: z.union([z.literal(1), z.literal(2), z.literal(4), z.literal(8)]).optional(),
      product: z.string().optional(),
      provider: z.enum(['massed', 'shadeform']).optional(),
      idleShutdown: z.boolean().optional(),
      renderers: z.array(z.string()).min(1).max(10).optional(),
    },
    run: (ctx: Ctx, args: ToolArgs) => turnOnCloud(ctx, args as unknown as TurnOnArgs),
  },
  shut_down_cloud_machine: {
    writes: true,
    scope: 'rende:write',
    description: 'Admins only: shut a cloud machine down. What it renders now goes back to the queue (finished frames stay), the Maxon license goes back to the account, and the VM is deleted, so it stops costing. Pass its name, like CLOUD-01.',
    input: { name: z.string() },
    run: async (ctx: Ctx, args: ToolArgs) => {
      const machine = await cloudMachineByName(ctx, (args as unknown as { name: string }).name);
      const out = await shutDownCloudMachine(ctx, { machineId: machine.id });
      return { name: machine.name, status: out.status, next: 'It gives the license back and the VM is deleted in about a minute. cloud_machine_progress shows it.' };
    },
  },
  test_recipe: {
    writes: true,
    scope: 'rende:write',
    description:
      'Admins only: test a renderer recipe (YAML, saved or not) on ONE machine. The agent there looks for the program (detect) and, with job, downloads the scene of that job and renders ONE frame (default: the first frame of the job) with this recipe, outside the job queue (no failure counts). It runs between two tasks of that machine, even if the machine does not take jobs. Without job, it only looks for the program. Returns the test id: call test_result with it every minute or so. timeoutMinutes: default 30, up to 180. One test per machine at a time; it expires if nobody picks it up in 60 minutes.',
    input: {
      yaml: z.string().max(200_000).describe('The whole recipe file, in YAML.'),
      machine: z.string().describe('The machine name, like TOWER-02 (list_machines).'),
      job: JobNumber.optional().describe('A job whose scene this program opens; its scene is downloaded for the test.'),
      frame: z.number().int().optional(),
      timeoutMinutes: z.number().int().min(1).max(180).optional(),
    },
    run: async (ctx: Ctx, args: ToolArgs) => {
      const started = await startRecipeTest(ctx, args);
      return { ...started, next: 'Call test_result with this id in a minute.' };
    },
  },
  save_recipe: {
    writes: true,
    scope: 'rende:write',
    description:
      'Admins only: save a renderer recipe (YAML). A new id becomes a new renderer, saved OFF (turn it on with set_recipe_access). An id that exists gets a new version: the version in the YAML must be higher than the newest (a saved version never changes). If the renderer is on (ADMINS or EVERYONE), new jobs use the new version right away, so it needs a test_recipe that PASSED with this exact text and rendered a frame in the last 7 days.',
    input: { yaml: z.string().max(200_000).describe('The whole recipe file, the same text that passed the test.') },
    run: async (ctx: Ctx, args: ToolArgs) => {
      const saved = await saveRecipe(ctx, args);
      return { ...saved, next: saved.created ? 'It is OFF: call set_recipe_access with ADMINS to try it on real jobs, and turn its switch on in each machine page.' : 'New jobs with this renderer use this version.' };
    },
  },
  set_recipe_access: {
    writes: true,
    scope: 'rende:write',
    description:
      'Admins only: who can send jobs with a renderer. OFF: no new job, and no machine takes tasks of it (jobs already queued wait). ADMINS: only admins (to try it). EVERYONE: every artist. Careful with c4d-redshift: it is the renderer of every production job.',
    input: { recipe: z.string().describe('The recipe id.'), access: z.enum(['OFF', 'ADMINS', 'EVERYONE']) },
    run: async (ctx: Ctx, args: ToolArgs) => setRecipeAccess(ctx, args),
  },
} as const;

/** Os nomes das ferramentas e os escopos que existem, tirados da própria tabela. */
export const TOOL_NAMES = Object.keys(TOOLS);

export function isWriteTool(name: string): boolean {
  return (TOOLS as Record<string, { writes?: boolean }>)[name]?.writes === true;
}

/** O token da Conta traz escopos; o pessoal, nenhum (pode tudo que o dono pode). */
export function hasScope(scopes: readonly string[], needed: string): boolean {
  return scopes.length === 0 || scopes.includes(needed);
}

/**
 * O erro que volta para o modelo: a frase do Rende e o que fazer (`hint`). Pelo campo, e não pelo `instanceof`:
 * no Next, módulos carregados duas vezes têm classes diferentes (o achado da miniatura, 16/10/2026).
 */
function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : 'Something went wrong.';
  const hint = typeof error === 'object' && error !== null ? (error as { hint?: unknown }).hint : undefined;
  return typeof hint === 'string' && hint !== '' ? `${message} ${hint}` : message;
}

/**
 * Pendura as ferramentas num `McpServer`. Para cada chamada: quem é (a fábrica), este token pode (o escopo), cabe
 * na cota — e a regra confere o papel. O erro do Rende volta como texto (`isError`), com a dica.
 */
export function registerTools(server: McpServer, caller: () => McpCaller, quota: McpQuota): void {
  for (const [name, tool] of Object.entries(TOOLS)) {
    const isWrite = 'writes' in tool && tool.writes === true;
    server.registerTool(name, { description: tool.description, inputSchema: tool.input }, async (args: unknown) => {
      const who = caller();
      if (!hasScope(who.scopes, tool.scope)) return { isError: true, content: [{ type: 'text' as const, text: `This connection does not have the "${tool.scope}" permission. Connect again and allow it.` }] };
      const verdict = checkMcpQuota(quota, who.quotaKey, isWrite, who.ctx.now);
      if (!verdict.ok) return { isError: true, content: [{ type: 'text' as const, text: `Too many calls. Wait ${verdict.retryAfterSeconds}s and try again.` }] };
      const ctx: Ctx = { ...who.ctx, requestId: who.ctx.requestId ?? `mcp-${name}-${randomUUID()}` };
      try {
        const out: unknown = await tool.run(ctx, args as ToolArgs);
        if (typeof out === 'string') return { content: [{ type: 'text' as const, text: out }] };
        if (hasImage(out)) {
          return { content: [{ type: 'text' as const, text: JSON.stringify(out.data, null, 2) }, { type: 'image' as const, data: out[IMAGE].data, mimeType: out[IMAGE].mimeType }] };
        }
        return { content: [{ type: 'text' as const, text: JSON.stringify(out, null, 2) }] };
      } catch (error) {
        return { isError: true, content: [{ type: 'text' as const, text: errorText(error) }] };
      }
    });
  }
}
