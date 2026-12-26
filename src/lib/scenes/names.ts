/**
 * OS NOMES DO ENVIO — puros, o navegador e o servidor usam os mesmos.
 *
 *   - o que sobe: um `.zip` (o "Save Project with Assets" zipado) ou um `.c4d` solto;
 *   - o `.c4d` dentro do zip: um caminho relativo, sem `..`, terminado em `.c4d` — é o `sceneFile`
 *     do job, e o agente o acha na pasta extraída pelo caminho (`agent/scene.ts`);
 *   - qual `.c4d` vale quando o zip tem mais de um: a regra da farm antiga: um só, ele;
 *     senão o que tem o nome do zip (sem diferença de caixa, espaço, `_` e `-`); senão o que contém (ou está contido no) nome do zip; senão o primeiro. O artista pode trocar;
 *   - o nome do job: o do `.c4d`, sem a extensão.
 *
 * Desde a etapa 5 dos renderizadores (21/12/2026), a cena não é só o `.c4d`: cada receita diz as extensões
 * dela (`scene`, o Blender lê o `.blend`), e as funções recebem a lista das que a farm aceita (`extensions`,
 * minúsculas, com o ponto). Sem a lista, só o `.c4d`, como antes.
 */

import { isSafeRelativePath } from '@/lib/agent/protocol';

/** As cenas de antes da etapa 5: só o `.c4d`. */
export const C4D_SCENES: readonly string[] = ['.c4d'];

/** `zip`, ou `scene` (uma cena solta, `.c4d` ou `.blend`). */
export type SceneUploadKind = 'zip' | 'scene';

/** A extensão do arquivo, minúscula e com o ponto (`CENA.C4D` → `.c4d`); vazia sem ponto. */
export function extensionOf(fileName: string): string {
  const name = baseName(fileName.trim()).toLowerCase();
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot);
}

/** `.zip`, ou uma cena com uma das extensões; `null` para o resto. */
export function sceneUploadKind(fileName: string, extensions: readonly string[] = C4D_SCENES): SceneUploadKind | null {
  const ext = extensionOf(fileName);
  if (ext === '.zip') return 'zip';
  return extensions.includes(ext) ? 'scene' : null;
}

/** A cena dentro do zip: relativa, sem `..`, com uma das extensões, até 500 caracteres. */
export function isScenePath(path: string, extensions: readonly string[] = C4D_SCENES): boolean {
  return path.length <= 500 && isSafeRelativePath(path) && extensions.includes(extensionOf(path));
}

/** As extensões numa frase: `.c4d or .blend`. */
export function extensionsText(extensions: readonly string[]): string {
  const list = extensions.length === 0 ? C4D_SCENES : extensions;
  return list.length === 1 ? list[0] ?? '' : `${list.slice(0, -1).join(', ')} or ${list.at(-1) ?? ''}`;
}

/** O último pedaço do caminho (`CENA04/CENA04_R3.c4d` → `CENA04_R3.c4d`). */
export function baseName(path: string): string {
  return path.split(/[\\/]/u).pop() ?? path;
}

/** O nome sem a extensão (`CENA04_R3.c4d` → `CENA04_R3`, `shot.blend` → `shot`). */
function stemOf(path: string): string {
  const name = baseName(path);
  const ext = extensionOf(name);
  return ext === '' ? name : name.slice(0, -ext.length);
}

/** O nome do job que vem do arquivo: `CENA04_R3.c4d` → `CENA04_R3`. */
export function jobNameFromScene(sceneFile: string): string {
  const name = stemOf(sceneFile).trim();
  return name === '' ? 'Scene' : name.slice(0, 200);
}

/** O nome sem caixa, espaço, `_` e `-` (a comparação da farm antiga). */
function normalized(name: string): string {
  return name.toLowerCase().replace(/[\s_-]+/gu, '');
}

/** Os níveis de pasta de um caminho (`a/b/c.c4d` → 2): o mais raso ganha o empate. */
function depth(path: string): number {
  return path.split('/').length - 1;
}

/**
 * Os `.c4d` de um zip que podem ser a cena: sem `__MACOSX/`, sem os `._nome` que o Finder põe, sem
 * pasta escondida, na ordem do mais raso para o mais fundo (e por nome).
 */
export function sceneCandidates(paths: readonly string[], extensions: readonly string[] = C4D_SCENES): string[] {
  return paths
    .map((path) => path.replace(/\\/gu, '/'))
    .filter((path) => isScenePath(path, extensions))
    .filter((path) => !path.split('/').some((part) => part === '__MACOSX' || part.startsWith('.')))
    .sort((a, b) => depth(a) - depth(b) || a.localeCompare(b));
}

/** O `.c4d` que vale por padrão (a regra da farm antiga), ou `null` sem nenhum. */
export function pickSceneFile(candidates: readonly string[], zipName: string): string | null {
  if (candidates.length <= 1) return candidates[0] ?? null;
  const wanted = normalized(baseName(zipName).replace(/\.zip$/iu, ''));
  const stem = (path: string): string => normalized(stemOf(path));
  return (
    candidates.find((path) => stem(path) === wanted) ??
    candidates.find((path) => wanted !== '' && (wanted.includes(stem(path)) || stem(path).includes(wanted))) ??
    candidates[0] ??
    null
  );
}
