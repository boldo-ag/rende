/**
 * AS SAÍDAS DE UMA TAREFA — os frames contados pelos arquivos, a limpeza antes do render, os AOVs
 * recolhidos depois dele e a lista que vai no `complete`.
 *
 * A PASTA DO JOB é `<workDir>/out/job-<número>/`: a imagem principal na raiz (`-oimage`) e os AOVs em
 * `AOV/` (`-omultipass`). As tarefas do mesmo job dividem a pasta; cada uma mexe só nos SEUS frames.
 *
 *   rende-teste0001.png                                   a imagem principal (`<base><frame>.<ext>`)
 *   AOV/rende-teste_AOV_diffuse filter_1_0001.exr         um AOV do multipass
 *   AOV/rende-teste_AOV_Cryptomatte0001.exr               o AOV com arquivo próprio, recolhido
 *
 * PROGRESSO PELOS ARQUIVOS: a cada 2 s, quantos frames da tarefa já têm a imagem principal. O nome é
 * o do C4D: a base, o frame com 3 ou 4 dígitos ou mais (`Name0000`, `Name000`, `Name.0000`,
 * `Name_0000`) e, quase sempre, a extensão.
 *
 * O AOV COM ARQUIVO PRÓPRIO (Cryptomatte e afins) ignora o nome do `-omultipass` e toma o nome do
 * multipass da CENA (o teste na torre). Neste Mac (C4D 2026.4) ele caiu na pasta do `-oimage`, ao
 * lado das imagens principais; a especificação esperava a pasta da cena, no cache. O agente recolhe
 * das duas: no fim da tarefa, a imagem nova da pasta da cena e a da raiz do job que não é a principal
 * vão para `AOV/`. A raiz fica só com as imagens principais.
 *
 * OS FRAMES AO VIVO (0.7.0): `frameFiles` lista os arquivos de UM frame enquanto o render anda, já
 * com o nome que eles vão ter no fim (o AOV com arquivo próprio como `AOV/<nome>`) e de onde lê-los.
 *
 * AS PISTAS (0.8.0): duas tarefas do MESMO job podem renderizar ao mesmo tempo, na mesma pasta do job
 * e com a mesma pasta da cena. Por isso cada passo aqui olha só os frames DA TAREFA: o progresso, a
 * limpeza, o AOV recolhido da pasta da cena e da raiz do job, e a lista do fim. Um arquivo novo sem
 * frame no nome só é da tarefa quando ninguém mais usou as pastas ao mesmo tempo (`lanes.ts`).
 */

import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { isSafeRelativePath, type OutputFileReport, type TaskFrames } from '../src/lib/agent/protocol';

/** As extensões de imagem que um render do C4D grava. */
const IMAGE_EXTENSIONS = new Set(['exr', 'png', 'tif', 'tiff', 'jpg', 'jpeg', 'tga', 'bmp', 'psd', 'psb', 'hdr', 'dpx', 'iff', 'b3d', 'rla', 'rpf', 'sgi', 'rgb']);

export function isImageFile(name: string): boolean {
  const dot = name.lastIndexOf('.');
  return dot > 0 && IMAGE_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

/**
 * O começo do nome dos arquivos de saída, tirado do nome da cena: `OPERA TEASER CENA04.c4d` →
 * `OPERA_TEASER_CENA04`. Com o take (os takes mandados juntos, 22/10/2026), ele no fim:
 * `OPERA_TEASER_CENA04_Wide`. Só letras, números, `.`, `_` e `-`: o nome vira chave no R2 e passa por
 * Windows, macOS e Linux.
 */
export function outputBase(sceneFile: string, take: string | null = null): string {
  const name = sceneFile.split(/[\\/]/u).pop() ?? sceneFile;
  // Sem a extensão da cena: o `.c4d`, o `.blend` ou a de uma receita de comando (etapa 5).
  const stem = name.replace(/\.[a-z0-9]{1,10}$/iu, '');
  const clean = (text: string): string =>
    text
      .normalize('NFD')
      .replace(/[̀-ͯ]/gu, '')
      .replace(/[^A-Za-z0-9._-]+/gu, '_')
      .replace(/_+/gu, '_')
      .replace(/^[._-]+|[._-]+$/gu, '');
  const base = clean(stem) === '' ? 'frame' : clean(stem);
  // Os takes mandados juntos (22/10/2026): `OPERA_TEASER_CENA04_Wide`.
  const suffix = take === null ? '' : clean(take);
  return suffix === '' ? base : `${base}_${suffix}`;
}

/** Os frames da tarefa, em ordem (`-frame start end step`). */
export function taskFrameList(frames: Pick<TaskFrames, 'start' | 'end' | 'step'>): number[] {
  const out: number[] = [];
  for (let frame = frames.start; frame <= frames.end; frame += frames.step) out.push(frame);
  return out;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

/** O frame de uma imagem principal (`<base>0001.png` → 1), ou `null` se o arquivo não é uma. */
export function mainImageFrame(fileName: string, base: string): number | null {
  const match = new RegExp(`^${escapeRegExp(base)}[._]?(\\d{3,})(\\.[A-Za-z0-9]+)?$`, 'u').exec(fileName);
  if (match === null) return null;
  const extension = match[2];
  if (extension !== undefined && !isImageFile(`x${extension}`)) return null;
  return Number(match[1]);
}

/** O frame no fim de um nome qualquer (`…_AOV_diffuse filter_1_0001.exr` → 1), ou `null`. */
export function trailingFrame(fileName: string): number | null {
  const match = /(\d{3,})(\.[A-Za-z0-9]+)?$/u.exec(fileName);
  return match === null ? null : Number(match[1]);
}

/**
 * O frame de um arquivo da pasta do job (nome relativo, com `/`). Na raiz, primeiro a regra da
 * imagem principal: com uma base que termina em número (`SHOT_010` → `SHOT_0100001.png`), os
 * dígitos do fim do nome não são o frame. Em `AOV/`, os dígitos do fim.
 */
export function fileFrame(relativeName: string, base: string): number | null {
  const leaf = relativeName.split('/').pop() ?? relativeName;
  if (relativeName.includes('/')) return trailingFrame(leaf);
  return mainImageFrame(leaf, base) ?? trailingFrame(leaf);
}

/** Os frames da tarefa que já têm a imagem principal, dentre os nomes da raiz do job. */
export function framesWithImage(names: readonly string[], base: string, frames: ReadonlySet<number>): Set<number> {
  const done = new Set<number>();
  for (const name of names) {
    const frame = mainImageFrame(name, base);
    if (frame !== null && frames.has(frame)) done.add(frame);
  }
  return done;
}

/** `[1, 2, 3, 7, 9, 10]` → `1-3, 7, 9-10` (para a frase de erro). */
export function formatFrameRanges(frames: readonly number[]): string {
  const sorted = [...new Set(frames)].sort((a, b) => a - b);
  const parts: string[] = [];
  let i = 0;
  while (i < sorted.length) {
    const start = sorted[i] as number;
    let end = start;
    while (i + 1 < sorted.length && sorted[i + 1] === end + 1) {
      i += 1;
      end = sorted[i] as number;
    }
    parts.push(start === end ? `${start}` : `${start}-${end}`);
    i += 1;
  }
  return parts.join(', ');
}

// ─────────────────────────────── O disco ───────────────────────────────

export interface FileEntry {
  /** Relativo à pasta varrida, sempre com `/`. */
  readonly name: string;
  readonly bytes: number;
  readonly mtimeMs: number;
}

/** Os arquivos de uma pasta e das de dentro. Pasta que não existe: lista vazia. */
export async function walkFiles(root: string, prefix = ''): Promise<FileEntry[]> {
  let entries;
  try {
    entries = await readdir(join(root, prefix), { withFileTypes: true });
  } catch {
    return [];
  }
  const out: FileEntry[] = [];
  for (const entry of entries) {
    const name = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) out.push(...(await walkFiles(root, name)));
    else if (entry.isFile()) {
      try {
        const info = await stat(join(root, name));
        out.push({ name, bytes: info.size, mtimeMs: info.mtimeMs });
      } catch {
        // Sumiu entre a lista e o stat (o C4D trocando o arquivo): fica para a próxima volta.
      }
    }
  }
  return out;
}

/** Os nomes dos arquivos da raiz do job (onde moram as imagens principais). */
export async function rootFileNames(jobDir: string): Promise<string[]> {
  try {
    return (await readdir(jobDir, { withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => entry.name);
  } catch {
    return [];
  }
}

/**
 * Antes do render: apaga o que uma tentativa anterior DESTES frames deixou (a tarefa que voltou para
 * a fila e caiu na mesma máquina). Sem isso, a imagem velha contaria como frame feito.
 */
export async function removeStaleOutputs(jobDir: string, base: string, frames: ReadonlySet<number>): Promise<number> {
  let removed = 0;
  for (const file of await walkFiles(jobDir)) {
    if (!isImageFile(file.name)) continue;
    const frame = fileFrame(file.name, base);
    if (frame === null || !frames.has(frame)) continue;
    await rm(join(jobDir, ...file.name.split('/')), { force: true });
    removed += 1;
  }
  return removed;
}

/** A foto das imagens de uma pasta (a da cena), para saber depois o que o render escreveu nela. */
export async function snapshotImages(dir: string): Promise<Map<string, string>> {
  const shot = new Map<string, string>();
  for (const file of await walkFiles(dir)) {
    if (isImageFile(file.name)) shot.set(file.name, `${file.bytes}:${file.mtimeMs}`);
  }
  return shot;
}

async function moveInto(from: string, to: string): Promise<void> {
  await mkdir(dirname(to), { recursive: true });
  await rename(from, to);
}

export interface CollectInput {
  readonly jobDir: string;
  readonly base: string;
  readonly frames: ReadonlySet<number>;
  /** A pasta da cena no cache, e a foto dela tirada antes de o C4D abrir. */
  readonly sceneDir: string;
  readonly sceneSnapshot: ReadonlyMap<string, string>;
  /**
   * Outra tarefa deste agente usou a pasta do job ou a da cena ao mesmo tempo (as pistas, 0.8.0): a
   * imagem nova da pasta da cena SEM frame no nome não tem dono certo e fica onde está. Padrão: `false`.
   */
  readonly shared?: boolean;
}

/**
 * Depois do render: o AOV com arquivo próprio vai para `AOV/` — a imagem destes frames que apareceu
 * (ou mudou) na pasta da cena, e a imagem da raiz do job, destes frames, que não é a principal.
 * Devolve os nomes novos, relativos à pasta do job.
 *
 * SÓ OS FRAMES DA TAREFA (0.8.0): com duas pistas no mesmo job, a pasta da cena junta o Cryptomatte
 * das duas, e cada uma leva só o dela. A imagem nova sem frame no nome vai junto só quando a tarefa
 * teve as pastas só para ela (`shared` falso, o de sempre com uma pista).
 */
export async function collectAovs(input: CollectInput): Promise<string[]> {
  const moved: string[] = [];
  const aovDir = join(input.jobDir, 'AOV');
  for (const file of await walkFiles(input.sceneDir)) {
    if (!isImageFile(file.name) || input.sceneSnapshot.get(file.name) === `${file.bytes}:${file.mtimeMs}`) continue;
    const frame = trailingFrame(file.name.split('/').pop() ?? file.name);
    if (frame === null ? input.shared === true : !input.frames.has(frame)) continue;
    await moveInto(join(input.sceneDir, ...file.name.split('/')), join(aovDir, ...file.name.split('/')));
    moved.push(`AOV/${file.name}`);
  }
  for (const name of await rootFileNames(input.jobDir)) {
    if (!isImageFile(name) || mainImageFrame(name, input.base) !== null) continue;
    const frame = trailingFrame(name);
    if (frame === null || !input.frames.has(frame)) continue;
    const target = reportName(`AOV/${name}`);
    await moveInto(join(input.jobDir, name), join(input.jobDir, ...target.split('/')));
    moved.push(target);
  }
  // O AOV que caiu numa pasta com o caminho do computador do artista (`C:/Users/…`, o #145): para `AOV/`.
  for (const file of await walkFiles(input.jobDir)) {
    const target = reportName(file.name);
    if (target === file.name || !isImageFile(file.name)) continue;
    const frame = trailingFrame(target.split('/').pop() ?? target);
    if (frame === null || !input.frames.has(frame)) continue;
    await moveInto(join(input.jobDir, ...file.name.split('/')), join(input.jobDir, ...target.split('/')));
    moved.push(target);
  }
  return moved;
}

/**
 * O NOME QUE O SERVIDOR ACEITA (23/10/2026, o job #145). O AOV com arquivo próprio segue o caminho da CENA, e
 * uma cena salva com o caminho do computador do artista (`./C:/Users/Nina/…/AOV/…`) faz o C4D do Linux criar
 * essas pastas dentro da pasta do job; no Windows, o mesmo vira um nome com `\`. O servidor recusa os dois
 * (`isSafeRelativePath`), e o frame falhava. Arquivo na raiz fica como está; em `AOV/`, com pedaços aceitos,
 * também; o resto vira `AOV/<nome do arquivo>`.
 */
export function reportName(name: string): string {
  const parts = name.split(/[\\/]/u);
  if (parts.length === 1) return name;
  const clean = !name.includes('\\') && parts.every((part) => part !== '' && part !== '.' && part !== '..' && !/^[A-Za-z]:$/u.test(part));
  if (parts[0] === 'AOV' && clean) return name;
  return `AOV/${parts.at(-1) ?? name}`;
}

/** Os nomes dos arquivos de uma pasta e das de dentro, sem `stat` (relativos, com `/`). Pasta que não existe: lista vazia. */
export async function listFileNames(root: string, prefix = ''): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(join(root, prefix), { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const entry of entries) {
    const name = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) out.push(...(await listFileNames(root, name)));
    else if (entry.isFile()) out.push(name);
  }
  return out;
}

/** Um arquivo de um frame: o nome FINAL (o que vai no `complete`), de onde lê-lo agora, o tamanho e a hora. */
export interface FrameFileEntry {
  readonly name: string;
  readonly source: string;
  readonly bytes: number;
  readonly mtimeMs: number;
}

export interface FrameFilesInput {
  readonly jobDir: string;
  readonly base: string;
  /** A pasta da cena no cache, e a foto dela tirada antes de o C4D abrir. */
  readonly sceneDir: string;
  readonly sceneSnapshot: ReadonlyMap<string, string>;
}

/**
 * Os arquivos de UM frame enquanto o render anda (os frames ao vivo, 0.7.0), com o nome que eles vão
 * ter no fim da tarefa — a regra de `collectAovs` e `taskFiles`: a imagem principal (na raiz), o que
 * já está em `AOV/`, a imagem da raiz deste frame que não é a principal (o AOV com arquivo próprio)
 * como `AOV/<nome>`, e a imagem nova (ou mudada) da pasta da cena deste frame como `AOV/<caminho>`.
 * Só os deste frame passam pelo `stat`: a pasta do job junta os frames de todas as tarefas.
 */
export async function frameFiles(input: FrameFilesInput, frame: number): Promise<FrameFileEntry[]> {
  const found: Array<{ readonly name: string; readonly source: string; readonly scene: string | null }> = [];
  for (const name of await listFileNames(input.jobDir)) {
    const source = join(input.jobDir, ...name.split('/'));
    if (name.includes('/') || mainImageFrame(name, input.base) !== null) {
      if (fileFrame(name, input.base) === frame) found.push({ name, source, scene: null });
    } else if (trailingFrame(name) === frame) {
      found.push({ name: isImageFile(name) ? `AOV/${name}` : name, source, scene: null });
    }
  }
  for (const name of await listFileNames(input.sceneDir)) {
    if (isImageFile(name) && trailingFrame(name.split('/').pop() ?? name) === frame) {
      found.push({ name: `AOV/${name}`, source: join(input.sceneDir, ...name.split('/')), scene: name });
    }
  }
  const out: FrameFileEntry[] = [];
  for (const file of found) {
    try {
      const info = await stat(file.source);
      // Na pasta da cena, só o que o render escreveu (a textura com número no nome não conta).
      if (file.scene !== null && input.sceneSnapshot.get(file.scene) === `${info.size}:${info.mtimeMs}`) continue;
      // Já com o nome do fim (o AOV numa pasta com o caminho do artista vira `AOV/<nome>`, como no `collectAovs`).
      out.push({ name: reportName(file.name), source: file.source, bytes: info.size, mtimeMs: info.mtimeMs });
    } catch {
      // Sumiu entre a lista e o stat: fica para a próxima volta.
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Os arquivos da tarefa, para o `complete`: os destes frames (a principal e os AOVs) e os sem frame
 * escritos depois que a tarefa começou. O nome é relativo à pasta do job, com `/`.
 */
export async function taskFiles(jobDir: string, base: string, frames: ReadonlySet<number>, sinceMs: number): Promise<OutputFileReport[]> {
  const files: OutputFileReport[] = [];
  for (const file of await walkFiles(jobDir)) {
    // A rede de segurança (o #145): um nome que o servidor recusa derrubaria o frame inteiro. Fica de fora.
    if (!isSafeRelativePath(file.name)) continue;
    const frame = fileFrame(file.name, base);
    const mine = frame !== null ? frames.has(frame) : file.mtimeMs >= sinceMs;
    if (mine) files.push({ name: file.name, bytes: file.bytes, frame, key: null });
  }
  return files.sort((a, b) => a.name.localeCompare(b.name));
}
