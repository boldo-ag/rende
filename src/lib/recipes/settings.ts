/**
 * A TELA SETTINGS › RENDERERS (22/12/2026, etapa 7 de notas internas), só do admin: a lista das
 * receitas, uma receita por dentro (o texto, as máquinas, os testes) e a conferência do texto que está no editor.
 *
 * As regras de salvar, testar e ligar são as mesmas do MCP (`manage.ts`, `tests.ts`); aqui mora só o que a tela
 * precisa saber ANTES de pedir: por que o "Save" ainda não pode (`saveBlock`), o que a receita roda nas máquinas
 * (`runs`) e com quais jobs dá para testar.
 */

import { z } from 'zod';

import { can, requireMachineAdmin } from '@/lib/auth/permissions';
import { parseInput } from '@/lib/command';
import type { Ctx } from '@/lib/ctx';
import type { Db, RecipeAccess, RecipeTestStatus } from '@/lib/db/types';
import { isOlderVersion } from '@/lib/desktop/version-gate';
import { ago } from '@/lib/jobs/labels';

import { getRecipe, listRecipes } from './manage';
import { sceneExtensionsOf, type Recipe } from './schema';
import { expireStale, passedTestOf, TEST_AGENT_VERSION, yamlHash } from './tests';
import { validateRecipe, type RecipeIssue } from './validate';

/** Quem pode abrir a tela (o item do menu do avatar também). */
export function canManageRecipes(ctx: Ctx): boolean {
  return ctx.user.kind === 'user' && can(ctx.user.role, 'machine:manage');
}

// ─────────────────────────────── A lista ───────────────────────────────

export interface RendererRow {
  readonly id: string;
  readonly name: string;
  readonly access: RecipeAccess;
  readonly version: number;
  /** As máquinas que têm o programa e estão ligadas para ele: `TOWER-01, TOWER-02`. */
  readonly machines: string;
  readonly jobs: number;
}

/** As receitas da farm; `null` para quem não é admin (a página dá 404). */
export async function rendererRows(ctx: Ctx): Promise<RendererRow[] | null> {
  if (!canManageRecipes(ctx)) return null;
  const [recipes, jobs] = await Promise.all([listRecipes(ctx), ctx.db.job.groupBy({ by: ['recipeId'], where: { deletedAt: null, status: { in: ['QUEUED', 'RENDERING', 'PAUSED'] } }, _count: { _all: true } })]);
  return recipes.map((recipe) => {
    const on = (recipe.machines ?? []).filter((machine) => machine.on && machine.agentHasIt).map((machine) => machine.name);
    return {
      id: recipe.id,
      name: recipe.name,
      access: recipe.off ? 'OFF' : recipe.access,
      version: recipe.latestVersion,
      machines: on.length === 0 ? 'None' : on.length <= 3 ? on.join(', ') : `${on.slice(0, 3).join(', ')} and ${on.length - 3} more`,
      jobs: jobs.find((row) => row.recipeId === recipe.id)?._count._all ?? 0,
    };
  });
}

// ─────────────────────────────── Uma receita ───────────────────────────────

export interface TestRow {
  readonly id: string;
  readonly status: RecipeTestStatus;
  /** `v3 · BLENDER-VM · #779, frame 6 · 2 h ago`. */
  readonly note: string;
}

/** As máquinas onde dá para testar: o nome e o que atrasaria o teste. */
export interface TestMachine {
  readonly name: string;
  readonly note: string | null;
}

export interface RendererScreen {
  readonly id: string;
  readonly name: string;
  readonly access: RecipeAccess;
  readonly version: number;
  readonly latest: number;
  readonly yaml: string;
  readonly versions: readonly { readonly version: number; readonly note: string }[];
  readonly machines: readonly { readonly id: string; readonly name: string; readonly enabled: boolean; readonly seen: boolean }[];
  readonly tests: readonly TestRow[];
  /** Os jobs não terminados com ela: desligar deixa esses jobs esperando. */
  readonly jobs: number;
}

/** A receita aberta, na versão pedida (padrão: a mais nova); `null`: não existe, ou não é admin. */
export async function rendererScreen(ctx: Ctx, input: { readonly id: string; readonly version?: string | string[] | undefined }): Promise<RendererScreen | null> {
  if (!canManageRecipes(ctx)) return null;
  const versions = await ctx.db.recipeVersion.findMany({ where: { recipeId: input.id }, select: { version: true }, orderBy: { version: 'desc' } });
  const latest = versions[0]?.version;
  if (latest === undefined) return null;
  const wanted = Number(input.version);
  const detail = await getRecipe(ctx, { recipe: input.id, version: versions.some((row) => row.version === wanted) ? wanted : latest });
  await expireStale(ctx.db, ctx.now);
  const [machines, tests, jobs] = await Promise.all([
    ctx.db.machineRecipe.findMany({ where: { recipeId: input.id, machine: { removedAt: null } }, select: { enabled: true, seenAt: true, machine: { select: { id: true, name: true } } }, orderBy: { machine: { name: 'asc' } } }),
    ctx.db.recipeTest.findMany({ where: { recipeId: input.id }, orderBy: { createdAt: 'desc' }, take: 8, select: { id: true, status: true, recipeVersion: true, frame: true, createdAt: true, machine: { select: { name: true } }, job: { select: { number: true } } } }),
    ctx.db.job.count({ where: { recipeId: input.id, deletedAt: null, status: { in: ['QUEUED', 'RENDERING', 'PAUSED'] } } }),
  ]);
  return {
    id: detail.id,
    name: detail.name,
    access: detail.access,
    version: detail.version,
    latest,
    yaml: detail.yaml,
    versions: detail.versions.map((row) => ({ version: row.version, note: `${ago(new Date(row.savedAt), ctx.now)} · ${row.savedBy ?? 'came with Rende'}` })),
    machines: machines.map((row) => ({ id: row.machine.id, name: row.machine.name, enabled: row.enabled, seen: row.seenAt !== null })),
    tests: tests.map((row) => ({ id: row.id, status: row.status, note: [`v${row.recipeVersion}`, row.machine.name, row.job === null ? 'only looked for the program' : `#${row.job.number}, frame ${row.frame ?? '?'}`, ago(row.createdAt, ctx.now)].join(' · ') })),
    jobs,
  };
}

/** As máquinas do seletor "Machine" do teste, as que respondem primeiro. */
export async function testMachines(ctx: Ctx): Promise<TestMachine[]> {
  requireMachineAdmin(ctx.user);
  const rows = await ctx.db.machine.findMany({ where: { removedAt: null, lastSeenAt: { not: null } }, select: { name: true, agentVersion: true, lastSeenAt: true }, orderBy: { name: 'asc' } });
  const silent = (row: { readonly lastSeenAt: Date | null }): boolean => row.lastSeenAt === null || ctx.now.getTime() - row.lastSeenAt.getTime() > 3 * 60_000;
  return rows
    .map((row): TestMachine => ({ name: row.name, note: silent(row) ? 'offline' : row.agentVersion === null || isOlderVersion(row.agentVersion, TEST_AGENT_VERSION) ? 'needs an agent update' : null }))
    .sort((a, b) => Number(a.note !== null) - Number(b.note !== null));
}

// ─────────────────────────────── A conferência do editor ───────────────────────────────

export const CheckRecipeInput = z.object({ yaml: z.string().max(200_000) });

export interface RecipeCheck {
  readonly errors: readonly RecipeIssue[];
  readonly warnings: readonly RecipeIssue[];
  readonly id: string | null;
  readonly name: string | null;
  readonly version: number | null;
  /** A receita já existe: salvar cria uma versão. */
  readonly exists: boolean;
  /** Um teste com este mesmo texto passou, com um frame. */
  readonly tested: boolean;
  /** Por que o "Save" ainda não pode; `null`: pode. */
  readonly saveBlock: string | null;
  /** O número da próxima versão, quando a do texto já está salva. */
  readonly nextVersion: number | null;
  /** O que ela roda nas máquinas, para ler antes de testar ou ligar. */
  readonly runs: readonly { readonly when: string; readonly command: string }[];
  /** Os últimos jobs com uma cena que ela abre, para o teste. */
  readonly jobs: readonly { readonly number: number; readonly name: string }[];
}

const NOTHING = { id: null, name: null, version: null, exists: false, tested: false, nextVersion: null, runs: [], jobs: [] } as const;

/** O comando para ler: os argumentos com espaço ficam entre aspas, e o grupo opcional, entre colchetes. */
function commandText(items: readonly (string | readonly string[])[]): string {
  const quote = (value: string): string => (/[\s"']/u.test(value) ? JSON.stringify(value) : value);
  return items.map((item) => (typeof item === 'string' ? quote(item) : `[${item.map(quote).join(' ')}]`)).join(' ');
}

/** O que a receita manda rodar, em cada momento. */
export function runsOf(recipe: Recipe): RecipeCheck['runs'] {
  const install = recipe.install?.linux;
  return [
    ...(recipe.detect.version?.command === undefined ? [] : [{ when: 'To find the version', command: commandText(recipe.detect.version.command) }]),
    {
      when: 'For each frame',
      command: recipe.render.command === undefined ? ['Cinema 4D Commandline', ...(recipe.render.gpu_args ?? []), ...(recipe.render.extra_args ?? [])].join(' ') : commandText([...recipe.render.command, ...(recipe.render.gpu_args === undefined ? [] : [recipe.render.gpu_args])]),
    },
    ...(install === undefined ? [] : [{ when: 'As root, on a new cloud machine', command: install.startsWith('builtin:') ? `The setup that comes with Rende (${install.slice('builtin:'.length)})` : install.trim() }]),
  ];
}

/** Os últimos jobs cuja cena a receita abre (e que ainda está no R2: 30 dias). */
async function sampleJobs(db: Db, recipe: Recipe, now: Date): Promise<RecipeCheck['jobs']> {
  const scenes = sceneExtensionsOf(recipe);
  return db.job.findMany({
    where: { kind: 'RENDER', deletedAt: null, sceneKey: { not: null }, createdAt: { gte: new Date(now.getTime() - 29 * 86_400_000) }, OR: scenes.map((ext) => ({ sceneFile: { endsWith: ext, mode: 'insensitive' as const } })) },
    orderBy: { number: 'desc' },
    take: 12,
    select: { number: true, name: true },
  });
}

/** Confere o texto do editor, sem salvar nem rodar: os erros com a linha, e o que falta para salvar. */
export async function checkRecipe(ctx: Ctx, input: unknown): Promise<RecipeCheck> {
  const { yaml } = parseInput(CheckRecipeInput, input);
  requireMachineAdmin(ctx.user);
  if (yaml.trim() === '') return { ...NOTHING, errors: [], warnings: [], saveBlock: 'Choose a recipe file, or paste one.' };
  const checked = validateRecipe(yaml);
  const recipe = checked.recipe;
  if (recipe === null) return { ...NOTHING, errors: checked.errors, warnings: checked.warnings, saveBlock: `Fix the ${checked.errors.length === 1 ? 'error' : `${checked.errors.length} errors`} first.` };
  const [existing, passed, jobs] = await Promise.all([
    ctx.db.recipe.findUnique({ where: { id: recipe.id }, select: { access: true, versions: { select: { version: true, yaml: true }, orderBy: { version: 'desc' } } } }),
    passedTestOf(ctx.db, yaml, ctx.now),
    sampleJobs(ctx.db, recipe, ctx.now),
  ]);
  const latest = existing?.versions[0]?.version ?? 0;
  const same = existing?.versions.find((row) => row.version === recipe.version);
  const taken = existing !== null && recipe.version <= latest;
  const saveBlock = taken
    ? same !== undefined && yamlHash(same.yaml) === yamlHash(yaml)
      ? `Nothing to save: this is version ${recipe.version}, as it was saved.`
      : `Version ${recipe.version} is already saved, and a saved version never changes.`
    : existing !== null && existing.access !== 'OFF' && passed === null
      ? 'New jobs would use this version right away. Test it first, with a job, so it renders a frame.'
      : null;
  return {
    errors: checked.errors,
    warnings: checked.warnings,
    id: recipe.id,
    name: recipe.name,
    version: recipe.version,
    exists: existing !== null,
    tested: passed !== null,
    saveBlock,
    nextVersion: taken ? latest + 1 : null,
    runs: runsOf(recipe),
    jobs,
  };
}

/** O arquivo de uma versão, para o "Export": o texto igual ao salvo. */
export async function recipeFile(ctx: Ctx, input: { readonly id: string; readonly version: string | null }): Promise<{ readonly name: string; readonly yaml: string }> {
  requireMachineAdmin(ctx.user);
  const recipe = await getRecipe(ctx, { recipe: input.id, ...(input.version === null ? {} : { version: Number(input.version) }) });
  return { name: `${recipe.id}-v${recipe.version}.yaml`, yaml: recipe.yaml };
}
