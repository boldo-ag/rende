/**
 * A CHAVE DA CENA (`Job.sceneKey`) — onde o agente busca a cena. Neste marco só existe `file:`, um
 * caminho absoluto desta máquina, e só em dev (`allowLocalScenes`); a chave do R2 chega no marco
 * do R2.
 *
 *   file:/Users/leo/cenas/teste.c4d         (o que o `npm run dev:job -- --scene-key` grava)
 *   file:///Users/leo/cenas/teste.c4d       (URL de arquivo, também vale)
 *   file:C:\cenas\teste.c4d                   (Windows)
 *
 * Puro, sem disco: o `dev:job` e o agente usam o mesmo.
 */

import { fileURLToPath } from 'node:url';

export const FILE_SCHEME = 'file:';

/** O esquema da chave (`file`, `r2`…), ou `null` sem esquema. */
export function sceneKeyScheme(key: string): string | null {
  const match = /^([a-z][a-z0-9+.-]*):/iu.exec(key);
  return match === null || /^[A-Za-z]$/u.test(match[1] ?? '') ? null : (match[1] ?? '').toLowerCase();
}

/** O caminho absoluto de uma chave `file:`, ou `null` se ela não é uma chave `file:` válida. */
export function fileKeyPath(key: string, windows: boolean): string | null {
  if (!key.toLowerCase().startsWith(FILE_SCHEME)) return null;
  if (key.toLowerCase().startsWith('file://')) {
    try {
      return fileURLToPath(key, { windows });
    } catch {
      return null;
    }
  }
  const path = key.slice(FILE_SCHEME.length);
  const absolute = windows ? /^[A-Za-z]:[\\/]/u.test(path) || path.startsWith('\\\\') : path.startsWith('/');
  return absolute ? path : null;
}
