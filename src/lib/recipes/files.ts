/**
 * As receitas que vêm com o Rende, lidas da pasta `recipes/` (21/12/2026). Só o worker lê (ao subir); o painel
 * lê do banco. Na imagem do worker, a pasta vai em `/app/recipes` (`Dockerfile`).
 */

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { RecipeFile } from './store';

/** Os `.yaml` da pasta, em ordem de nome. Pasta que não existe: nenhum. */
export async function readRecipeFiles(dir: string): Promise<RecipeFile[]> {
  const names = await readdir(dir).catch(() => [] as string[]);
  const files: RecipeFile[] = [];
  for (const name of names.filter((item) => item.endsWith('.yaml')).sort()) files.push({ file: name, text: await readFile(join(dir, name), 'utf8') });
  return files;
}
