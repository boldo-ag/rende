/**
 * A RECEITA NO AGENTE (20/12/2026, etapa 2 de notas internas).
 *
 * O agente lê o Redshift da receita `recipes/c4d-redshift.yaml`, embutida no executável, e não mais das listas
 * escritas no código: os trechos do log que derrubam o render, os que só avisam, os de licença, o começo do
 * frame, o percentual, o fim do frame, a versão do Redshift (a variável da VM e a linha do console) e os
 * argumentos do `Commandline` (o `-redshift-gpu` de cada placa, o `-redshift-log-console`).
 *
 * O que continua no código, no adaptador `c4d`: achar o C4D, montar o `Commandline` (a licença, o
 * `-noopengl`, o `setup_c4d_env`, `-take`, `-frame`, `-oimage`, `-omultipass`), o probe, o
 * "Texture '…' Not Found" (um padrão, não um trecho) e o tempo do Redshift ("Rendering time:"), que só os
 * tempos por fase usam (`timings.ts`).
 *
 * Por enquanto as receitas são sempre as embutidas: o servidor ainda não manda receitas (etapa 3b). Uma
 * receita embutida que não passa na conferência derruba o agente ao ligar — o teste confere antes, e o build
 * também.
 */

import redshiftYaml from '../recipes/c4d-redshift.yaml' with { type: 'text' };
import type { Recipe } from '../src/lib/recipes/schema';
import { placeholdersIn, validateRecipe } from '../src/lib/recipes/validate';

/** A receita do texto, ou um erro com a lista do que está errado. */
export function loadRecipe(text: string, where: string): Recipe {
  const out = validateRecipe(text);
  if (out.recipe === null) {
    const problems = out.errors.map((issue) => `${issue.path === '' ? '' : `${issue.path}: `}${issue.message}${issue.line === undefined ? '' : ` (line ${issue.line})`}`);
    throw new Error(`The recipe ${where} is not valid:\n  ${problems.join('\n  ')}`);
  }
  return out.recipe;
}

/** As regras do log de uma receita, já compiladas. */
export interface LogRules {
  /** Derrubam o render na hora: os `error` e os `no_license` (a licença também derruba, como antes). */
  readonly fatal: readonly string[];
  readonly warning: readonly string[];
  readonly noLicense: readonly string[];
  readonly nodeError: readonly string[];
  readonly frameStarted: RegExp | null;
  readonly progress: RegExp | null;
  readonly frameDone: RegExp;
}

const compile = (source: string | undefined): RegExp | null => (source === undefined ? null : new RegExp(source, 'u'));

export function logRulesOf(recipe: Recipe): LogRules {
  const noLicense = recipe.log.no_license ?? [];
  return {
    fatal: [...(recipe.log.error ?? []), ...noLicense],
    warning: recipe.log.warning ?? [],
    noLicense,
    nodeError: recipe.log.node_error ?? [],
    frameStarted: compile(recipe.log.frame_started),
    progress: compile(recipe.log.progress),
    frameDone: new RegExp(recipe.log.frame_done, 'u'),
  };
}

/** O percentual de uma linha de progresso: um grupo (o percentual) ou dois (feito e total). Até 100. */
export function percentOf(match: RegExpExecArray): number {
  const first = Number(match[1]);
  if (match.length > 2 && match[2] !== undefined) {
    const total = Number(match[2]);
    return total > 0 ? Math.min(100, Math.round((first / total) * 100)) : 0;
  }
  return Math.min(100, first);
}

/** Troca as lacunas de um argumento (`{gpu}` → `0`). `{{` e `}}` viram `{` e `}`. */
export function fill(value: string, values: Readonly<Record<string, string>>): string {
  return value.replace(/\{\{|\}\}|\{([a-z0-9_]+)\}/gu, (whole, name: string | undefined) => {
    if (whole === '{{') return '{';
    if (whole === '}}') return '}';
    return name !== undefined && name in values ? (values[name] ?? '') : whole;
  });
}

/** Os valores das lacunas: a que não tem valor, ou tem texto vazio, conta como vazia. */
export type Values = Readonly<Partial<Record<string, string>>>;

const empty = (value: string, values: Values): boolean => placeholdersIn(value).some((name) => (values[name] ?? '') === '');

/** Um item de comando da receita: um argumento, ou um grupo que só entra com todas as lacunas cheias. */
export type CommandItem = string | readonly string[];

/**
 * O comando da receita com as lacunas cheias, numa lista (nunca um texto de shell). Um GRUPO
 * (`["--take", "{take}"]`) some inteiro quando uma lacuna dele fica vazia; um argumento solto fica, mesmo vazio.
 */
export function buildCommand(items: readonly CommandItem[], values: Values): string[] {
  const out: string[] = [];
  for (const item of items) {
    if (typeof item === 'string') out.push(fill(item, values as Record<string, string>));
    else if (!item.some((value) => empty(value, values))) out.push(...item.map((value) => fill(value, values as Record<string, string>)));
  }
  return out;
}

/** As variáveis de ambiente da receita. A que ficaria com uma lacuna vazia fica de fora: sem placa na pista, nada de `CUDA_VISIBLE_DEVICES=""`. */
/** O `.cmd` e o `.bat` do Windows só rodam pelo `cmd.exe`. */
export function wrapShell(program: string, args: readonly string[]): { command: string; args: string[] } {
  return /\.(cmd|bat)$/iu.test(program) ? { command: 'cmd.exe', args: ['/d', '/s', '/c', program, ...args] } : { command: program, args: [...args] };
}

export function buildEnv(env: Readonly<Record<string, string>> | undefined, values: Values): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env ?? {})) {
    if (!empty(value, values)) out[key] = fill(value, values as Record<string, string>);
  }
  return out;
}

/** A versão no texto pelo `detect.version.match` da receita: a primeira linha que bate. Até 64 letras. */
export function versionIn(text: string, recipe: Recipe): string | null {
  const match = recipe.detect.version?.match;
  if (match === undefined) return null;
  const pattern = new RegExp(match, 'u');
  for (const line of text.split(/\r?\n/u)) {
    const found = pattern.exec(line.trim())?.[1];
    if (found !== undefined && found !== '') return found.slice(0, 64);
  }
  return null;
}

/** A linha que derruba a tarefa: a da MÁQUINA (`node_error`, volta sem contar falha) ou a da CENA (`error`). */
export function errorLine(line: string, rules: LogRules): { readonly kind: 'node-error' | 'scene-error'; readonly message: string } | null {
  const text = line.trim();
  if (rules.nodeError.some((marker) => text.includes(marker))) return { kind: 'node-error', message: text };
  if (rules.fatal.some((marker) => text.includes(marker))) return { kind: 'scene-error', message: text };
  return null;
}

/** A receita do Redshift, a de todas as tarefas de hoje. */
export const REDSHIFT_RECIPE: Recipe = loadRecipe(redshiftYaml, 'c4d-redshift (built in)');
export const REDSHIFT_RULES: LogRules = logRulesOf(REDSHIFT_RECIPE);

// ─────────────────────────────── A receita de cada tarefa (21/12/2026, etapa 3b) ───────────────────────────────

/** As receitas que vêm dentro do agente, pelo id. */
const BUILT_IN: ReadonlyMap<string, Recipe> = new Map([
  [REDSHIFT_RECIPE.id, REDSHIFT_RECIPE],
]);

/** O que a tarefa diz da receita. Nula: o Redshift. */
export interface TaskRecipeRef {
  readonly recipe: { readonly id: string; readonly version: number; readonly yaml: string | null } | null;
}

/** O id da receita da tarefa. */
export function recipeIdOf(task: TaskRecipeRef): string {
  return task.recipe?.id ?? REDSHIFT_RECIPE.id;
}

const fromServer = new Map<string, Recipe>();
const rulesCache = new WeakMap<Recipe, LogRules>();

/** As regras do log da receita, compiladas uma vez. */
export function rulesFor(recipe: Recipe): LogRules {
  let rules = rulesCache.get(recipe);
  if (rules === undefined) {
    rules = recipe === REDSHIFT_RECIPE ? REDSHIFT_RULES : logRulesOf(recipe);
    rulesCache.set(recipe, rules);
  }
  return rules;
}

/**
 * A receita da tarefa (21/12/2026): o YAML que o servidor mandou, na versão em que o job nasceu (conferido uma
 * vez por versão), ou a embutida quando ele não vem (o servidor de antes, ou o texto ainda não está no banco).
 * Um YAML que não passa na conferência, ou de outro id, cai na embutida com um aviso; sem embutida, erro.
 */
export function recipeOfTask(task: TaskRecipeRef, warn: (line: string) => void): Recipe {
  const id = recipeIdOf(task);
  const builtIn = BUILT_IN.get(id) ?? null;
  const ref = task.recipe;
  if (ref === null || ref.yaml === null) {
    if (builtIn === null) throw new Error(`The server sent no text for the renderer "${id}", and this agent does not have it built in.`);
    return builtIn;
  }
  const key = `${ref.id}@${ref.version}`;
  const cached = fromServer.get(key);
  if (cached !== undefined) return cached;
  try {
    const recipe = loadRecipe(ref.yaml, key);
    if (recipe.id !== ref.id) throw new Error(`The recipe ${key} says its id is "${recipe.id}".`);
    fromServer.set(key, recipe);
    return recipe;
  } catch (error) {
    if (builtIn === null) throw error;
    warn(`${error instanceof Error ? error.message : String(error)}; using the built-in ${id} recipe`);
    fromServer.set(key, builtIn);
    return builtIn;
  }
}
