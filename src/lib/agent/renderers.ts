/**
 * O QUE O INSTALADOR DO LINUX PODE INSTALAR (22/12/2026, etapa 8c de notas internas) — a prova na VM limpa
 * mostrou que o `install/linux` sempre instalava o Cinema 4D e pedia a conta da Maxon, mesmo numa farm só de Blender.
 *
 * O instalador pergunta aqui, com o token da máquina, quais renderizadores ligados na farm sabem se instalar (os mesmos
 * da VM da nuvem, `installableRenderers`), e busca o `install.linux` dos escolhidos. A lista é texto, uma linha por
 * renderizador, fácil de ler no bash: `id|nome|cinema4d|script|programa;programa` (os dois do meio são 0 ou 1).
 */

import { installableRenderers } from '@/lib/cloud/renderers';
import { plainName } from '@/lib/cloud/setup-script';
import { NotFoundError } from '@/lib/errors';

import type { AgentCtx } from './context';

export async function linuxRendererList(ctx: Pick<AgentCtx, 'db'>): Promise<string> {
  const all = await installableRenderers(ctx.db);
  return all
    .map((item) => [item.id, plainName(item.name), item.maxonLicense ? '1' : '0', item.install === null ? '0' : '1', (item.install?.programs ?? []).filter((path) => !/[|;\r\n]/u.test(path)).join(';')].join('|') + '\n')
    .join('');
}

/** O `install.linux` de um renderizador ligado na farm. O do Cinema 4D mora no próprio instalador. */
export async function linuxRendererScript(ctx: Pick<AgentCtx, 'db'>, id: string): Promise<string> {
  const script = (await installableRenderers(ctx.db)).find((item) => item.id === id)?.install?.script;
  if (script === undefined) throw new NotFoundError('Renderer install', id);
  return `${script}\n`;
}
