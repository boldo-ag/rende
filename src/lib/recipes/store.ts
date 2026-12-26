/**
 * AS RECEITAS NO BANCO (21/12/2026, etapa 3b de notas internas).
 *
 * `Recipe` é o renderizador (o id, o nome, quem pode usar); `RecipeVersion`, o YAML de cada versão (nenhuma
 * é apagada: o job lembra a versão em que nasceu, e a tarefa leva esse texto ao agente). As receitas que vêm
 * com o Rende (`recipes/*.yaml`) entram aqui quando o worker sobe (`syncBuiltInRecipes`): um arquivo com
 * versão maior vira uma versão nova; uma versão que já existe não muda.
 *
 * Quem pode usar (`RecipeAccess`): `EVERYONE`, `ADMINS` ou `OFF` (nenhum job
 * novo, e nenhuma máquina pega tarefa dela).
 */

import { can } from '@/lib/auth/permissions';
import type { Actor, Ctx } from '@/lib/ctx';
import type { Db, RecipeAccess } from '@/lib/db/types';
import { ConflictError, ForbiddenError, NotFoundError } from '@/lib/errors';

import { extensionOf, extensionsText } from '@/lib/scenes/names';

import { DEFAULT_RECIPE } from './ids';
import { sceneExtensionsOf } from './schema';
import { validateRecipe } from './validate';

export { DEFAULT_RECIPE } from './ids';

/**
 * Quem pode usar cada receita que vem com o Rende, na primeira vez que ela entra no banco. As outras: `OFF`. O Blender
 * já nasce ligado (22/12/2026, etapa 8c): é o renderizador que qualquer empresa tem, sem licença. Um banco que já tem a
 * receita não muda.
 */
export const BUILT_IN_ACCESS: Readonly<Record<string, RecipeAccess>> = { [DEFAULT_RECIPE]: 'EVERYONE', 'blender-cycles': 'EVERYONE' };

/** A receita está desligada na farm (`OFF`). */
export function recipeOff(recipe: { readonly id: string; readonly access: RecipeAccess }): boolean {
  return recipe.access === 'OFF';
}

/** Quem olha pode mandar job com a receita. O sistema (o worker, os scripts) pode tudo o que não está desligado. */
export function canUseRecipe(actor: Actor, recipe: { readonly id: string; readonly access: RecipeAccess }): boolean {
  if (recipeOff(recipe)) return false;
  if (recipe.access === 'EVERYONE' || actor.kind === 'system') return true;
  return actor.kind === 'user' && can(actor.role, 'job:manage-any');
}

export interface RecipeChoice {
  readonly id: string;
  readonly name: string;
  readonly version: number;
  /** As cenas que ela renderiza (`[".c4d"]`, `[".blend"]`, etapa 5): o formulário filtra por elas. */
  readonly scene: readonly string[];
}

/** As extensões de cada versão já lida (`id@versão`): o texto de uma versão nunca muda. */
const scenesCache = new Map<string, readonly string[]>();

/**
 * As cenas de cada receita, pela versão mais nova (21/12/2026, etapa 5). A receita cujo texto o worker ainda não
 * pôs no banco fica com as do adaptador (o Blender: `.blend`; o resto: `.c4d`, como antes da etapa 5).
 */
async function scenesOf(db: Db, recipes: readonly { readonly id: string; readonly adapter: string }[], versions: ReadonlyMap<string, number>): Promise<Map<string, readonly string[]>> {
  const out = new Map<string, readonly string[]>();
  const missing: { id: string; version: number }[] = [];
  for (const recipe of recipes) {
    const version = versions.get(recipe.id) ?? 1;
    const cached = scenesCache.get(`${recipe.id}@${version}`);
    if (cached === undefined) missing.push({ id: recipe.id, version });
    else out.set(recipe.id, cached);
  }
  if (missing.length > 0) {
    const rows = await db.recipeVersion.findMany({ where: { OR: missing.map((row) => ({ recipeId: row.id, version: row.version })) }, select: { recipeId: true, version: true, yaml: true } });
    for (const row of rows) {
      const parsed = validateRecipe(row.yaml).recipe;
      const scenes = parsed === null ? [] : sceneExtensionsOf(parsed);
      scenesCache.set(`${row.recipeId}@${row.version}`, scenes);
      out.set(row.recipeId, scenes);
    }
  }
  for (const recipe of recipes) {
    if (!out.has(recipe.id)) out.set(recipe.id, recipe.adapter === 'blender' ? ['.blend'] : ['.c4d']);
  }
  return out;
}

/** A versão mais nova de cada receita (1 quando o worker ainda não pôs o texto). */
async function latestVersions(db: Db, ids: readonly string[]): Promise<Map<string, number>> {
  const rows = await db.recipeVersion.groupBy({ by: ['recipeId'], where: { recipeId: { in: [...ids] } }, _max: { version: true } });
  return new Map(rows.map((row) => [row.recipeId, row._max.version ?? 1]));
}

/** As receitas que quem olha pode usar, o Redshift primeiro: o seletor "Renderer" do New job e do "Render again". */
export async function usableRecipes(ctx: Ctx): Promise<RecipeChoice[]> {
  const recipes = await ctx.db.recipe.findMany({ select: { id: true, name: true, access: true, adapter: true }, orderBy: { id: 'asc' } });
  const usable = recipes.filter((recipe) => canUseRecipe(ctx.user, recipe));
  const versions = await latestVersions(ctx.db, usable.map((recipe) => recipe.id));
  const scenes = await scenesOf(ctx.db, usable, versions);
  return usable
    .map((recipe) => ({ id: recipe.id, name: recipe.name, version: versions.get(recipe.id) ?? 1, scene: scenes.get(recipe.id) ?? [] }))
    .sort((a, b) => (a.id === DEFAULT_RECIPE ? -1 : b.id === DEFAULT_RECIPE ? 1 : a.name.localeCompare(b.name)));
}

/** As cenas que quem olha pode mandar: as de todas as receitas que pode usar (o `.c4d` primeiro). */
export function sceneExtensionsFor(choices: readonly RecipeChoice[]): string[] {
  return [...new Set(choices.flatMap((choice) => choice.scene))];
}

/** A receita padrão de uma cena: a primeira que quem manda pode usar e que lê a extensão (o Redshift, para o `.c4d`). */
export function recipeForScene(choices: readonly RecipeChoice[], sceneFile: string): RecipeChoice | null {
  const ext = extensionOf(sceneFile);
  return choices.find((choice) => choice.scene.includes(ext)) ?? null;
}

/** A frase da cena que nenhuma receita lê. */
export function noRecipeForScene(sceneFile: string, choices: readonly RecipeChoice[]): string {
  const ext = extensionOf(sceneFile) || 'this';
  return `No renderer you can use renders ${ext} scenes. Send ${extensionsText(sceneExtensionsFor(choices))}.`;
}

/**
 * A receita de um job novo: confere que existe e que quem manda pode usar, e devolve a versão mais nova (a
 * que o job guarda). Recusa com a frase para a tela.
 */
export async function chooseRecipe(ctx: Ctx, recipeId: string, sceneFile?: string): Promise<{ readonly recipeId: string; readonly recipeVersion: number }> {
  const recipe = await ctx.db.recipe.findUnique({ where: { id: recipeId }, select: { id: true, name: true, access: true, adapter: true } });
  if (recipe === null) throw new NotFoundError('Renderer', recipeId);
  if (recipeOff(recipe)) throw new ConflictError('RECIPE_OFF', `${recipe.name} is turned off on this farm.`, { hint: 'Choose another renderer, or ask a Rende admin.' });
  if (!canUseRecipe(ctx.user, recipe)) throw new ForbiddenError(`Only an admin can send a job to ${recipe.name}.`, { hint: 'Ask a Rende admin.' });
  const versions = await latestVersions(ctx.db, [recipe.id]);
  // A cena tem que ser uma que a receita renderiza (etapa 5): o Blender não abre um `.c4d`.
  if (sceneFile !== undefined) {
    const scenes = (await scenesOf(ctx.db, [recipe], versions)).get(recipe.id) ?? [];
    const ext = extensionOf(sceneFile);
    if (!scenes.includes(ext)) throw new ConflictError('RECIPE_SCENE', `${recipe.name} does not render ${ext || 'this'} scenes.`, { hint: `It renders ${extensionsText(scenes)} scenes. Choose another renderer.` });
  }
  return { recipeId: recipe.id, recipeVersion: versions.get(recipe.id) ?? 1 };
}

/** O YAML de uma versão, ou `null` (o worker ainda não pôs o texto; o agente usa a receita embutida). */
export async function recipeText(db: Db, recipeId: string, version: number): Promise<string | null> {
  const row = await db.recipeVersion.findUnique({ where: { recipeId_version: { recipeId, version } }, select: { yaml: true } });
  return row?.yaml ?? null;
}

// ─────────────────────────────── O que cada máquina roda ───────────────────────────────

/**
 * As máquinas que rodam o Redshift (22/12/2026, etapa 6): o switch dele ligado, ou nenhuma linha de receita (o
 * agente de antes). A máquina só com o Blender tem linhas e nenhuma do Redshift ligada: as placas dela não são
 * lugar para um job do Redshift, e nem o urgente nem a previsão da fila contam com elas.
 */
export const RUNS_REDSHIFT = { OR: [{ recipes: { none: {} } }, { recipes: { some: { recipeId: DEFAULT_RECIPE, enabled: true } } }] };

/**
 * O `hello` (21/12/2026): as receitas que o agente diz que roda ganham a linha da máquina (`MachineRecipe`),
 * ligada quando a receita é de todos (`EVERYONE`, o Redshift) e desligada nas outras (o admin liga). A linha
 * que já existe só ganha a hora (o switch do admin fica). Uma receita que o Rende não conhece é ignorada.
 */
export async function noteMachineRecipes(db: Db, machineId: string, ids: readonly string[], now: Date): Promise<void> {
  if (ids.length === 0) return;
  const known = await db.recipe.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, access: true } });
  for (const recipe of known) {
    await db.machineRecipe.upsert({
      where: { machineId_recipeId: { machineId, recipeId: recipe.id } },
      create: { machineId, recipeId: recipe.id, enabled: recipe.access === 'EVERYONE', seenAt: now },
      update: { seenAt: now },
    });
  }
}

/**
 * As receitas que o agente procura na máquina (etapa 5): as ligadas na farm, menos a que vem dentro dele (o
 * Redshift tem caminho próprio), com o texto da versão mais nova.
 */
export async function farmRecipes(db: Db): Promise<{ id: string; version: number; adapter: string; yaml: string }[]> {
  const recipes = await db.recipe.findMany({ where: { id: { not: DEFAULT_RECIPE } }, select: { id: true, access: true, adapter: true }, orderBy: { id: 'asc' } });
  const on = recipes.filter((recipe) => !recipeOff(recipe));
  const versions = await latestVersions(db, on.map((recipe) => recipe.id));
  const out: { id: string; version: number; adapter: string; yaml: string }[] = [];
  for (const recipe of on) {
    const version = versions.get(recipe.id);
    if (version === undefined) continue;
    const text = await recipeText(db, recipe.id, version);
    if (text !== null) out.push({ id: recipe.id, version, adapter: recipe.adapter, yaml: text });
  }
  return out;
}

// ─────────────────────────────── As receitas que vêm com o Rende ───────────────────────────────

export interface RecipeFile {
  /** O nome do arquivo, para as frases. */
  readonly file: string;
  readonly text: string;
}

export interface SyncResult {
  /** `id@versão` das versões que entraram. */
  readonly added: string[];
  /** Os arquivos recusados, com o motivo. */
  readonly rejected: string[];
}

/**
 * Põe no banco as receitas de `recipes/`: cria a receita que não existe (com `BUILT_IN_ACCESS`, ou `OFF`) e a
 * versão que falta. Nunca muda uma versão que já existe, nem o acesso que o admin escolheu. O nome e o
 * adaptador seguem a versão mais nova.
 */
export async function syncBuiltInRecipes(db: Db, files: readonly RecipeFile[]): Promise<SyncResult> {
  const added: string[] = [];
  const rejected: string[] = [];
  for (const { file, text } of files) {
    const out = validateRecipe(text);
    if (out.recipe === null) {
      rejected.push(`${file}: ${out.errors.map((issue) => `${issue.path === '' ? '' : `${issue.path}: `}${issue.message}`).join('; ')}`);
      continue;
    }
    const recipe = out.recipe;
    const existing = await db.recipe.findUnique({ where: { id: recipe.id }, select: { id: true } });
    if (existing === null) {
      await db.recipe.create({ data: { id: recipe.id, name: recipe.name, adapter: recipe.adapter, access: BUILT_IN_ACCESS[recipe.id] ?? 'OFF' } });
    }
    const have = await db.recipeVersion.findUnique({ where: { recipeId_version: { recipeId: recipe.id, version: recipe.version } }, select: { version: true } });
    if (have !== null) continue;
    await db.recipeVersion.create({ data: { recipeId: recipe.id, version: recipe.version, yaml: text } });
    const newest = (await latestVersions(db, [recipe.id])).get(recipe.id) ?? recipe.version;
    if (newest === recipe.version) await db.recipe.update({ where: { id: recipe.id }, data: { name: recipe.name, adapter: recipe.adapter } });
    added.push(`${recipe.id}@${recipe.version}`);
  }
  return { added, rejected };
}
