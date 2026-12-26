/**
 * AS RECEITAS DO BANCO NESTA MÁQUINA (21/12/2026, etapa 5 de notas internas).
 *
 * O Redshift vem dentro do agente e vai pelo `hello`. As outras (o Blender, uma receita que alguém
 * salvou pelo MCP) moram só no banco: o agente pede o texto delas (`POST /api/agent/recipes`), roda o `detect` de
 * cada uma (`findProgram`, o mesmo do teste de receita) e diz ao servidor quais achou. Isso a cada 15 min: um
 * programa instalado depois, ou uma receita nova, aparece sem reiniciar o agente.
 *
 * O que sai daqui:
 *   - `ids()`: as receitas a pedir no `claim` (o servidor ainda confere o switch da máquina e o `OFF`);
 *   - `exeOf(id)`: o programa achado, para o render;
 *   - `probeScenes()`: as cenas que o lado de probe lê (`.c4d` com o C4D, `.blend` com o Blender).
 */

import type { Recipe } from '../src/lib/recipes/schema';
import type { AgentApi } from './api';
import { describe, type Logger } from './logger';
import { loadRecipe } from './recipe';
import type { Found } from './recipe-test';

/** De quanto em quanto tempo o agente procura de novo. */
export const FARM_RECIPES_MS = 15 * 60 * 1000;

/** Os adaptadores que este agente roda (um adaptador novo é código: o agente velho ignora a receita). */
const ADAPTERS: readonly string[] = ['c4d', 'blender', 'command'];

export interface FarmRecipe {
  readonly recipe: Recipe;
  /** A versão da receita (do banco), não do programa. */
  readonly recipeVersion: number;
  readonly exe: string;
  /** A versão do programa (`5.3.1`), quando o `detect` diz. */
  readonly version: string | null;
}

export interface FarmRecipesDeps {
  readonly api: Pick<AgentApi, 'recipes'>;
  readonly logger: Pick<Logger, 'info' | 'warn'>;
  /** O `detect` de uma receita nesta máquina. */
  readonly find: (recipe: Recipe) => Promise<Found>;
  /** A máquina tem o C4D (lê o `.c4d`). */
  readonly hasC4d: boolean;
}

export class FarmRecipes {
  private found = new Map<string, FarmRecipe>();

  constructor(private readonly deps: FarmRecipesDeps) {}

  /** As receitas do banco que a máquina roda. */
  ids(): string[] {
    return [...this.found.keys()];
  }

  get(id: string): FarmRecipe | undefined {
    return this.found.get(id);
  }

  /** Todas as achadas (o probe do Blender procura a de adaptador `blender`). */
  list(): FarmRecipe[] {
    return [...this.found.values()];
  }

  /** As cenas que o lado de probe lê: o `.c4d` com o C4D, o `.blend` com uma receita do Blender. */
  probeScenes(): string[] {
    const scenes = this.deps.hasC4d ? ['.c4d'] : [];
    if ([...this.found.values()].some((entry) => entry.recipe.adapter === 'blender')) scenes.push('.blend');
    return scenes;
  }

  private report(): { id: string; version: string | null }[] {
    return [...this.found.values()].map((entry) => ({ id: entry.recipe.id, version: entry.version }));
  }

  /** Pede as receitas, procura cada uma e diz o que achou. Nunca lança: o que falha fica como estava. */
  async refresh(): Promise<void> {
    const call = this.deps.api.recipes;
    if (call === undefined) return;
    let reply;
    try {
      reply = await call({ found: this.report() });
    } catch (error) {
      this.deps.logger.warn(`could not get the renderer recipes of the farm (${describe(error)})`);
      return;
    }
    const next = new Map<string, FarmRecipe>();
    for (const row of reply.recipes) {
      if (!ADAPTERS.includes(row.adapter)) continue;
      let recipe: Recipe;
      try {
        recipe = loadRecipe(row.yaml, `${row.id}@${row.version}`);
      } catch (error) {
        this.deps.logger.warn(`the recipe ${row.id}@${row.version} does not load on this agent (${describe(error)})`);
        continue;
      }
      const hit = await this.deps.find(recipe).catch(() => null);
      if (hit?.found === true && hit.exe !== null) next.set(row.id, { recipe, recipeVersion: row.version, exe: hit.exe, version: hit.version });
    }
    const before = this.found;
    this.found = next;
    for (const [id, entry] of next) {
      const old = before.get(id);
      if (old === undefined || old.exe !== entry.exe || old.version !== entry.version) this.deps.logger.info(`renderer ${entry.recipe.name}${entry.version === null ? '' : ` ${entry.version}`} found at ${entry.exe}`);
    }
    for (const [id, entry] of before) if (!next.has(id)) this.deps.logger.info(`renderer ${entry.recipe.name} is not on this machine anymore`);
    const changed = before.size !== next.size || [...next.keys()].some((id) => !before.has(id)) || [...next].some(([id, entry]) => before.get(id)?.version !== entry.version);
    if (!changed) return;
    try {
      await call({ found: this.report() });
    } catch (error) {
      this.deps.logger.warn(`could not tell the server the renderers of this machine (${describe(error)})`);
    }
  }

  /** Procura de novo a cada `FARM_RECIPES_MS`, até o sinal. */
  async loop(signal: AbortSignal, everyMs = FARM_RECIPES_MS): Promise<void> {
    while (!signal.aborted) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, everyMs);
        signal.addEventListener('abort', () => {
          clearTimeout(timer);
          resolve();
        }, { once: true });
      });
      if (!signal.aborted) await this.refresh();
    }
  }
}
