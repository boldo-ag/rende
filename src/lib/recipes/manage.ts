/**
 * MEXER NAS RECEITAS (21/12/2026, etapa 4 de notas internas): ler, salvar uma versão nova e
 * mudar quem pode usar. Quem chama é o MCP (o Claude da pessoa monta a receita); a tela vem na etapa 7.
 *
 * As regras de salvar:
 *   - só o admin salva e muda o acesso (receita é código: ela roda comandos nas máquinas);
 *   - a versão do YAML tem que ser maior que a mais nova (nenhuma versão muda depois de salva: o job lembra a
 *     versão em que nasceu);
 *   - a receita NOVA nasce `OFF`;
 *   - a versão nova de uma receita LIGADA (`ADMINS` ou `EVERYONE`) vale já para os jobs novos, então ela só
 *     entra com um teste que passou com o MESMO texto e renderizou um frame (`passedTestOf`).
 */

import { z } from 'zod';

import { can, requireMachineAdmin } from '@/lib/auth/permissions';
import { parseInput, runInTx } from '@/lib/command';
import { requireUser, type Ctx } from '@/lib/ctx';
import type { RecipeAccess } from '@/lib/db/types';
import { ConflictError, NotFoundError } from '@/lib/errors';

import { RecipeId } from './schema';
import { canUseRecipe, recipeOff } from './store';
import { passedTestOf, TEST_VALID_DAYS } from './tests';
import { validateRecipe } from './validate';

export const RECIPE_ACCESS = ['OFF', 'ADMINS', 'EVERYONE'] as const satisfies readonly RecipeAccess[];

const isAdmin = (ctx: Ctx): boolean => ctx.user.kind === 'system' || (ctx.user.kind === 'user' && can(ctx.user.role, 'machine:manage'));

export interface RecipeRow {
  readonly id: string;
  readonly name: string;
  readonly adapter: string;
  /** `OFF`, `ADMINS` ou `EVERYONE`. */
  readonly access: RecipeAccess;
  /** Desligada agora (`OFF`). */
  readonly off: boolean;
  readonly latestVersion: number;
  readonly versions: number;
  /** Só para o admin: as máquinas com o switch desta receita e se o agente disse que roda. */
  readonly machines?: readonly { readonly name: string; readonly on: boolean; readonly agentHasIt: boolean }[];
}

/** As receitas: o admin vê todas, com as máquinas; os outros, as que podem usar. */
export async function listRecipes(ctx: Ctx): Promise<RecipeRow[]> {
  requireUser(ctx);
  const admin = isAdmin(ctx);
  const recipes = await ctx.db.recipe.findMany({
    orderBy: { id: 'asc' },
    select: {
      id: true,
      name: true,
      adapter: true,
      access: true,
      versions: { select: { version: true }, orderBy: { version: 'desc' } },
      machines: { where: { machine: { removedAt: null } }, select: { enabled: true, seenAt: true, machine: { select: { name: true } } }, orderBy: { machine: { name: 'asc' } } },
    },
  });
  return recipes
    .filter((recipe) => admin || canUseRecipe(ctx.user, recipe))
    .map((recipe) => ({
      id: recipe.id,
      name: recipe.name,
      adapter: recipe.adapter,
      access: recipe.access,
      off: recipeOff(recipe),
      latestVersion: recipe.versions[0]?.version ?? 1,
      versions: recipe.versions.length,
      ...(admin ? { machines: recipe.machines.map((row) => ({ name: row.machine.name, on: row.enabled, agentHasIt: row.seenAt !== null })) } : {}),
    }));
}

export const GetRecipeInput = z.object({ recipe: RecipeId, version: z.number().int().min(1).optional() });

export interface RecipeDetail {
  readonly id: string;
  readonly name: string;
  readonly adapter: string;
  readonly access: RecipeAccess;
  readonly version: number;
  readonly yaml: string;
  readonly versions: readonly { readonly version: number; readonly savedAt: string; readonly savedBy: string | null }[];
}

/** Uma receita, com o YAML de uma versão (padrão: a mais nova) e a lista das versões. */
export async function getRecipe(ctx: Ctx, input: unknown): Promise<RecipeDetail> {
  const data = parseInput(GetRecipeInput, input);
  requireUser(ctx);
  const recipe = await ctx.db.recipe.findUnique({
    where: { id: data.recipe },
    select: { id: true, name: true, adapter: true, access: true, versions: { orderBy: { version: 'desc' }, select: { version: true, yaml: true, createdAt: true, createdBy: { select: { email: true } } } } },
  });
  if (recipe === null || (!isAdmin(ctx) && !canUseRecipe(ctx.user, recipe))) throw new NotFoundError('Renderer', data.recipe, { hint: 'list_recipes shows the renderers.' });
  const chosen = data.version === undefined ? recipe.versions[0] : recipe.versions.find((row) => row.version === data.version);
  if (chosen === undefined) throw new NotFoundError('Recipe version', `${data.recipe} v${data.version ?? '?'}`, { hint: `It has versions ${recipe.versions.map((row) => row.version).join(', ') || 'none yet'}.` });
  return {
    id: recipe.id,
    name: recipe.name,
    adapter: recipe.adapter,
    access: recipe.access,
    version: chosen.version,
    yaml: chosen.yaml,
    versions: recipe.versions.map((row) => ({ version: row.version, savedAt: row.createdAt.toISOString(), savedBy: row.createdBy?.email ?? null })),
  };
}

export const SaveRecipeInput = z.object({ yaml: z.string().min(1).max(200_000) });

export interface SavedRecipe {
  readonly id: string;
  readonly version: number;
  readonly access: RecipeAccess;
  readonly created: boolean;
  /** O teste que liberou a versão nova de uma receita ligada. */
  readonly testedBy: string | null;
}

/** Salva o YAML: uma receita nova (`OFF`) ou uma versão nova. Recusa com a frase do que fazer. */
export async function saveRecipe(ctx: Ctx, input: unknown): Promise<SavedRecipe> {
  const { yaml } = parseInput(SaveRecipeInput, input);
  requireMachineAdmin(ctx.user);
  const actor = requireUser(ctx);
  const checked = validateRecipe(yaml);
  if (checked.recipe === null) {
    throw new ConflictError('RECIPE_INVALID', `The recipe has ${checked.errors.length} error${checked.errors.length === 1 ? '' : 's'}.`, { hint: 'Call validate_recipe and fix every error first.' });
  }
  const recipe = checked.recipe;
  const existing = await ctx.db.recipe.findUnique({ where: { id: recipe.id }, select: { id: true, name: true, access: true, versions: { select: { version: true }, orderBy: { version: 'desc' }, take: 1 } } });

  if (existing === null) {
    await runInTx(ctx, async (tx) => {
      await tx.db.recipe.create({ data: { id: recipe.id, name: recipe.name, adapter: recipe.adapter, access: 'OFF' } });
      await tx.db.recipeVersion.create({ data: { recipeId: recipe.id, version: recipe.version, yaml, createdById: actor.id, createdAt: ctx.now } });
    });
    return { id: recipe.id, version: recipe.version, access: 'OFF', created: true, testedBy: null };
  }

  const latest = existing.versions[0]?.version ?? 0;
  if (recipe.version <= latest) {
    throw new ConflictError('RECIPE_VERSION_TAKEN', `${recipe.id} already has version ${latest}; a saved version never changes.`, { hint: `Set version: ${latest + 1} in the YAML, test it again, and save.` });
  }
  let testedBy: string | null = null;
  if (existing.access !== 'OFF') {
    const passed = await passedTestOf(ctx.db, yaml, ctx.now);
    if (passed === null) {
      throw new ConflictError('RECIPE_NOT_TESTED', `${existing.name} is on: new jobs would use this version right away, so it needs a passed test first.`, {
        hint: `Call test_recipe with this exact YAML, a machine and a job whose scene it renders; save when test_result says PASSED (a test counts for ${TEST_VALID_DAYS} days).`,
      });
    }
    testedBy = `${passed.id} on ${passed.machine}`;
  }
  await runInTx(ctx, async (tx) => {
    await tx.db.recipeVersion.create({ data: { recipeId: recipe.id, version: recipe.version, yaml, createdById: actor.id, createdAt: ctx.now } });
    await tx.db.recipe.update({ where: { id: recipe.id }, data: { name: recipe.name, adapter: recipe.adapter } });
  });
  return { id: recipe.id, version: recipe.version, access: existing.access, created: false, testedBy };
}

export const SetRecipeAccessInput = z.object({ recipe: RecipeId, access: z.enum(RECIPE_ACCESS) });

/** Quem pode mandar job com a receita. `OFF`: nenhum job novo, e as máquinas não pegam tarefa dela. */
export async function setRecipeAccess(ctx: Ctx, input: unknown): Promise<{ readonly id: string; readonly access: RecipeAccess; readonly was: RecipeAccess }> {
  const data = parseInput(SetRecipeAccessInput, input);
  requireMachineAdmin(ctx.user);
  const recipe = await ctx.db.recipe.findUnique({ where: { id: data.recipe }, select: { id: true, access: true } });
  if (recipe === null) throw new NotFoundError('Renderer', data.recipe, { hint: 'list_recipes shows the renderers.' });
  if (recipe.access !== data.access) await ctx.db.recipe.update({ where: { id: recipe.id }, data: { access: data.access } });
  return { id: recipe.id, access: data.access, was: recipe.access };
}
