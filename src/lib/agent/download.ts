/**
 * O AGENTE PARA BAIXAR (marco 6) — onde mora o executável de cada sistema, para
 * `GET /api/agent/download/<sistema>` entregar a quem tem token de máquina (o script de instalação
 * da torre, `src/lib/agent/install-windows.ts`, baixa por aqui).
 *
 * Os arquivos são os do `npm run agent:build` (`scripts/build-agent.ts`), na pasta `AGENT_DIST_DIR`.
 * No Docker, eles vêm dentro da imagem do painel (etapa 9a): o agente entregue é sempre o da versão do
 * servidor. Não ficam no R2: a regra de 30 dias do bucket os apagaria.
 */

import { stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { NotFoundError } from '@/lib/errors';

/** Os sistemas e o nome do arquivo de cada um (os mesmos de `scripts/build-agent.ts`). */
export const AGENT_FILES = {
  windows: 'rende-agent-windows-x64.exe',
  linux: 'rende-agent-linux-x64',
  macos: 'rende-agent-macos-arm64',
} as const;

export type AgentDownloadOs = keyof typeof AGENT_FILES;

export function isAgentDownloadOs(value: string): value is AgentDownloadOs {
  return Object.hasOwn(AGENT_FILES, value);
}

export interface AgentFile {
  readonly path: string;
  readonly name: string;
  readonly bytes: number;
}

/** O executável do sistema, ou 404 com o que fazer. */
export async function agentFile(os: string, env: Readonly<Record<string, string | undefined>> = process.env): Promise<AgentFile> {
  if (!isAgentDownloadOs(os)) throw new NotFoundError('Agent download', os, { hint: `Use one of: ${Object.keys(AGENT_FILES).join(', ')}.` });
  const name = AGENT_FILES[os];
  const path = join(resolve(env['AGENT_DIST_DIR']?.trim() || 'dist/agent'), name);
  try {
    const info = await stat(path);
    if (info.isFile()) return { path, name, bytes: info.size };
  } catch {
    // Cai no 404 abaixo.
  }
  throw new NotFoundError('Agent download', os, { hint: 'The agent for this system is not on the server yet: build it with `npm run agent:build`, or use the Rende image, which already has it.' });
}
