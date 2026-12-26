/**
 * OS RENDERIZADORES DE UMA VM (22/12/2026, etapa 6 de notas internas) — o que o "Add machine ›
 * Cloud" oferece e o que o script da VM instala, tirado das receitas do banco.
 *
 * Só entra a receita ligada na farm (não `OFF`) com `install.linux`. O `builtin:c4d-…` é o bloco do Cinema 4D
 * com o Redshift do nosso script (`setup-script.ts`); toda receita do Cinema 4D precisa dele e da licença da
 * Maxon. As outras (o Blender) são o script da própria receita, sem licença.
 */

import type { Db } from '@/lib/db/types';
import { DEFAULT_RECIPE } from '@/lib/recipes/ids';
import { recipeOff } from '@/lib/recipes/store';
import { validateRecipe } from '@/lib/recipes/validate';

import type { RendererInstall } from './setup-script';

/** O que a tela e o MCP mostram. */
export interface CloudRenderer {
  readonly id: string;
  readonly name: string;
  /** Instala o Cinema 4D e pega uma licença da Maxon. */
  readonly maxonLicense: boolean;
}

export interface InstallableRenderer extends CloudRenderer {
  /** O `install.linux` da receita; `null`: só o bloco do Cinema 4D. */
  readonly install: RendererInstall | null;
}

/** As receitas que uma VM pode instalar, o Redshift primeiro. `ids`: só estas, mesmo desligadas depois de escolhidas. */
export async function installableRenderers(db: Db, ids?: readonly string[]): Promise<InstallableRenderer[]> {
  const rows = await db.recipe.findMany({
    ...(ids === undefined ? {} : { where: { id: { in: [...ids] } } }),
    select: { id: true, name: true, access: true, versions: { orderBy: { version: 'desc' }, take: 1, select: { yaml: true } } },
  });
  const out: InstallableRenderer[] = [];
  for (const row of rows) {
    if (ids === undefined && recipeOff(row)) continue;
    const yaml = row.versions[0]?.yaml;
    const recipe = yaml === undefined ? null : validateRecipe(yaml).recipe;
    // O Redshift sem o texto no banco (o worker ainda não subiu): o bloco do Cinema 4D, como sempre.
    if (recipe === null) {
      if (row.id === DEFAULT_RECIPE) out.push({ id: row.id, name: row.name, maxonLicense: true, install: null });
      continue;
    }
    const script = recipe.install?.linux;
    if (script === undefined) continue;
    const builtin = script.startsWith('builtin:');
    out.push({
      id: row.id,
      name: row.name,
      maxonLicense: builtin || recipe.adapter === 'c4d' || recipe.license?.kind === 'maxon',
      install: builtin ? null : { name: row.name, script, programs: recipe.adapter === 'c4d' ? ['/opt/maxon/cinema4dr2026.400/bin/Commandline'] : (recipe.detect.executable?.linux ?? []) },
    });
  }
  return out.sort((a, b) => (a.id === DEFAULT_RECIPE ? -1 : b.id === DEFAULT_RECIPE ? 1 : a.name.localeCompare(b.name)));
}

/** `Cinema 4D 2026.4 and Redshift`, `Blender + Cycles`: o que o passo da instalação diz. */
export function installLabel(renderers: readonly CloudRenderer[]): string {
  const names = renderers.map((item) => (item.id === DEFAULT_RECIPE ? 'Cinema 4D 2026.4 and Redshift' : item.name));
  return names.length === 0 ? 'the renderers' : names.join(', ');
}
