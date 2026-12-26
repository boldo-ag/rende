/**
 * A CENA NO CACHE — o agente nunca renderiza na pasta do artista: ele COPIA a cena para
 * `<workDir>/scenes/<id>/` e renderiza dali. O AOV com arquivo próprio grava no caminho da cena, e
 * na pasta do artista ele sujaria (ou sobrescreveria) o trabalho de alguém.
 *
 * De onde a cena vem:
 *   - do R2 (marco 4): a chave é `cenas/<id do job>/<arquivo>` e o `claim` traz um link assinado de
 *     leitura (`scene.url`, 1 h). O agente baixa (`transfer.ts`, retomando se a rede cair, com o
 *     tamanho conferido), extrai e apaga o download;
 *   - de um caminho desta máquina (`file:`), só em dev (`allowLocalScenes`).
 *
 *   um `.zip`       é extraído (`unzip.ts`, com a trava de "zip slip");
 *   uma pasta       é copiada inteira (só `file:`);
 *   um `.c4d` solto é copiado junto com a pasta `tex/` vizinha, se existir (no R2, vai sozinho).
 *
 * O `<id>` sai da chave e do hash da cena: as tarefas do mesmo job (e de outro job com a mesma cena)
 * reaproveitam a cópia. A cópia nasce numa pasta temporária e só ganha o nome final quando está
 * inteira; o `.rende-scene.json` dentro dela diz que ela está pronta. Uma cópia pela metade (o
 * agente morreu no meio) é apagada e feita de novo.
 *
 * Com `hash` no job (o SHA-256 da cena, que o envio grava), o arquivo copiado é conferido: a cena
 * que mudou depois do envio é erro, e não um render da cena errada.
 *
 * O DISCO (0.12.0, `disk.ts`): antes de baixar, a cena tem que caber (o zip, o mesmo tanto extraído e
 * a folga); com o zip baixado, o tamanho de dentro dele e a folga. Não cabendo, o agente apaga o
 * cache sem uso e os crashes velhos do C4D; se nem assim couber, é `NoSpaceError`, e a tarefa volta
 * para a fila sem contar falha. O disco que enche no meio (ENOSPC) também. A tarefa segura a pasta da
 * cena (`holdDir`) até o fim (`release`), e a pasta segurada nunca é apagada.
 *
 * O `<id>` da cópia sai da chave: a chave do R2 é a chave do cache (o mesmo job, a mesma cópia).
 */

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, cp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';

import type { ClaimedTask } from '../src/lib/agent/protocol';

import { DISK_RESERVE_BYTES, downloadNeed, ensureRoom, holdDir, isNoSpace, NoSpaceError, SCENE_READY_MARKER, touch, type FreeBytes, type RoomOptions } from './disk';
import { fileKeyPath, sceneKeyScheme } from './scene-key';
import { downloadToFile, TransferError } from './transfer';
import { extractZip, readZipEntries, ZipError } from './unzip';

/** Uma cena solta (etapa 5): o `.c4d`, o `.blend`, ou a de uma receita de comando — qualquer extensão, menos o zip. */
const SCENE_FILE = /\.(?!zip$)[a-z0-9]{1,10}$/iu;

/** A cena não deu para preparar: a frase vai para o `fail` da tarefa. */
export class SceneError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SceneError';
  }
}

export interface PreparedScene {
  /** A pasta da cena no cache. */
  readonly dir: string;
  /** O `.c4d` dentro dela: é este que o C4D abre. */
  readonly file: string;
  /** A cópia já existia (outra tarefa do job passou por aqui). */
  readonly reused: boolean;
  readonly seconds: number;
  /** A tarefa terminou: a pasta da cena pode sair do cache quando faltar espaço (0.12.0). */
  readonly release: () => void;
}

const READY_MARKER = SCENE_READY_MARKER;

/** O id da cópia: os 16 primeiros caracteres do SHA-256 da chave e do hash da cena. */
export function sceneCacheId(key: string, hash: string | null): string {
  return createHash('sha256').update(`${key}\n${hash ?? ''}`).digest('hex').slice(0, 16);
}

/** O SHA-256 de um arquivo, lido em pedaços (a cena pode ter GBs). */
export async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** O hash do job, quando ele é mesmo um SHA-256 (o `dev:job` de cena falsa grava qualquer coisa). */
function expectedSha256(hash: string | null): string | null {
  return hash !== null && /^[0-9a-f]{64}$/iu.test(hash) ? hash.toLowerCase() : null;
}

async function kindOf(path: string): Promise<'file' | 'directory' | null> {
  try {
    const info = await stat(path);
    return info.isDirectory() ? 'directory' : info.isFile() ? 'file' : null;
  } catch {
    return null;
  }
}

/** A pasta `tex/` ao lado da cena (sem diferença de maiúsculas: `Tex/` também). */
async function siblingTex(sceneFile: string): Promise<string | null> {
  const parent = dirname(sceneFile);
  try {
    const entry = (await readdir(parent, { withFileTypes: true })).find((item) => item.isDirectory() && item.name.toLowerCase() === 'tex');
    return entry === undefined ? null : join(parent, entry.name);
  } catch {
    return null;
  }
}

/**
 * O `.c4d` que o job quer, dentro da pasta (extraída ou copiada): pelo nome do job — caminho
 * relativo ou só o nome, o mais raso primeiro —, ou o único `.c4d` da raiz.
 */
export async function findSceneFile(dir: string, wanted: string): Promise<string | null> {
  const wantedPath = wanted.replace(/\\/gu, '/');
  const direct = join(dir, ...wantedPath.split('/'));
  if (!wantedPath.split('/').includes('..') && (await kindOf(direct)) === 'file') return direct;
  const wantedName = basename(wantedPath).toLowerCase();
  // A extensão da cena do job (o `.c4d`, o `.blend`, etapa 5).
  const ext = /\.[a-z0-9]{1,10}$/u.exec(wantedName)?.[0] ?? '.c4d';
  const found: string[] = [];
  const walk = async (current: string): Promise<void> => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      if (entry.name === '__MACOSX') continue;
      const full = join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith(ext)) found.push(full);
    }
  };
  await walk(dir);
  const depth = (path: string): number => relative(dir, path).split(sep).length;
  const byName = found.filter((path) => basename(path).toLowerCase() === wantedName).sort((a, b) => depth(a) - depth(b));
  if (byName[0] !== undefined) return byName[0];
  const atRoot = found.filter((path) => depth(path) === 1);
  return atRoot.length === 1 ? (atRoot[0] ?? null) : null;
}

/** A cópia pronta que já está no cache, ou `null`. */
async function cachedScene(dir: string): Promise<string | null> {
  try {
    const marker = JSON.parse(await readFile(join(dir, READY_MARKER), 'utf8')) as { file?: unknown };
    if (typeof marker.file !== 'string') return null;
    const file = join(dir, ...marker.file.split('/'));
    return (await kindOf(file)) === 'file' ? file : null;
  } catch {
    return null;
  }
}

/** Copia (ou extrai) a cena de `source` para `target`, que ainda não existe. Devolve o `.c4d` da cópia. */
async function copyScene(source: string, target: string, sceneFile: string, expectedHash: string | null): Promise<string> {
  const kind = await kindOf(source);
  if (kind === null) throw new SceneError(`The scene is not there: ${source}`);
  await mkdir(target, { recursive: true });

  if (kind === 'file' && expectedHash !== null) {
    const actual = await sha256File(source);
    if (actual !== expectedHash) throw new SceneError(`The scene file changed after the job was sent (its SHA-256 is different): ${source}`);
  }

  if (kind === 'directory') {
    await cp(source, target, { recursive: true, preserveTimestamps: true, errorOnExist: false });
  } else if (/\.zip$/iu.test(source)) {
    try {
      await extractZip(source, target);
    } catch (error) {
      if (error instanceof ZipError) throw new SceneError(`Could not open the scene zip: ${error.message}`);
      throw error;
    }
  } else if (SCENE_FILE.test(source)) {
    await copyFile(source, join(target, basename(source)));
    const tex = await siblingTex(source);
    if (tex !== null) await cp(tex, join(target, basename(tex)), { recursive: true, preserveTimestamps: true });
  } else {
    throw new SceneError(`The scene must be a scene file (.c4d, .blend…), a .zip or a folder: ${source}`);
  }

  const file = kind === 'file' && SCENE_FILE.test(source) ? join(target, basename(source)) : await findSceneFile(target, sceneFile);
  if (file === null) throw new SceneError(`There is no ${sceneFile} in ${source}.`);
  return file;
}

/** A cena de um caminho desta máquina (dev): o arquivo (`.c4d` ou `.zip`) tem que caber antes de copiar. */
async function copyLocalScene(source: string, target: string, sceneFile: string, expectedHash: string | null, options: PrepareOptions): Promise<string> {
  const info = await stat(source).catch(() => null);
  if (info?.isFile() === true) await ensureRoom(info.size + DISK_RESERVE_BYTES, `this scene (${basename(source)})`, roomOptions(options));
  return copyScene(source, target, sceneFile, expectedHash);
}

export interface PrepareOptions {
  readonly workDir: string;
  readonly allowLocalScenes: boolean;
  readonly windows: boolean;
  /** Dispara quando a tarefa parou (o download para no meio). */
  readonly signal?: AbortSignal;
  readonly fetch?: typeof fetch;
  /** O andamento do download, para o log. */
  readonly onDownload?: (bytes: number, total: number | null) => void;
  /** A pasta de preferências do C4D (os crashes velhos saem quando falta espaço); `null`: não mexe. */
  readonly prefsRoot?: string | null;
  /** O espaço livre (o padrão: `statfs`; os testes trocam). */
  readonly free?: FreeBytes;
  /** O que foi apagado para abrir espaço, para o log. */
  readonly log?: (line: string) => void;
}

function roomOptions(options: PrepareOptions): RoomOptions {
  return {
    workDir: options.workDir,
    prefsRoot: options.prefsRoot ?? null,
    ...(options.free === undefined ? {} : { free: options.free }),
    ...(options.log === undefined ? {} : { log: options.log }),
  };
}

/** O nome do arquivo no fim da chave do R2 (`cenas/<id>/CENA04.zip` → `CENA04.zip`), se for zip ou c4d. */
export function bucketKeyFile(key: string): string | null {
  const leaf = key.split('/').pop() ?? '';
  return /^[A-Za-z0-9._+-]+\.[a-z0-9]{1,10}$/iu.test(leaf) && !leaf.startsWith('.') ? leaf : null;
}

/**
 * Baixa a cena do R2 para `staging` (que ainda não existe) e devolve o `.c4d` dela. O arquivo baixado
 * mora numa pasta à parte e some no fim: do zip fica só o que ele tinha dentro.
 */
async function downloadScene(job: ClaimedTask['job'], url: string, key: string, staging: string, options: PrepareOptions): Promise<string> {
  const leaf = bucketKeyFile(key);
  if (leaf === null) throw new SceneError(`The scene key does not end in a .zip or a scene file: ${key}`);
  const zip = /\.zip$/iu.test(leaf);
  if (job.scene.bytes !== null) await ensureRoom(downloadNeed(job.scene.bytes, zip), `this scene (${leaf})`, roomOptions(options));
  const downloads = `${staging}.download`;
  await rm(downloads, { recursive: true, force: true });
  await mkdir(downloads, { recursive: true });
  await mkdir(staging, { recursive: true });
  try {
    const archive = join(downloads, leaf);
    try {
      await downloadToFile(url, archive, {
        expectedBytes: job.scene.bytes,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
        onProgress: (bytes) => options.onDownload?.(bytes, job.scene.bytes),
      });
    } catch (error) {
      if (error instanceof TransferError) throw new SceneError(error.message.startsWith('Could not download the scene') ? error.message : `Could not download the scene: ${error.message}`);
      throw error;
    }
    if (zip) {
      // O zip baixado já ocupa o disco: agora falta o que sai dele, pelo tamanho de dentro.
      const inside = await zipBytes(archive);
      if (inside !== null) await ensureRoom(inside + DISK_RESERVE_BYTES, `this scene extracted (${leaf})`, roomOptions(options));
      try {
        await extractZip(archive, staging);
      } catch (error) {
        if (error instanceof ZipError) throw new SceneError(`Could not open the scene zip: ${error.message}`);
        throw error;
      }
      const file = await findSceneFile(staging, job.scene.file);
      if (file === null) throw new SceneError(`There is no ${job.scene.file} in the scene zip.`);
      return file;
    }
    const file = join(staging, leaf);
    await rename(archive, file);
    return file;
  } finally {
    await rm(downloads, { recursive: true, force: true });
  }
}

/** O tamanho do que sai do zip (o diretório central); `null`: o zip não abre (a extração diz por quê). */
async function zipBytes(archive: string): Promise<number | null> {
  try {
    return (await readZipEntries(archive)).reduce((sum, entry) => sum + entry.size, 0);
  } catch {
    return null;
  }
}

/** De onde a cena vem: o link do R2, ou o caminho `file:` desta máquina (só em dev). */
function sceneSource(job: ClaimedTask['job'], options: PrepareOptions): { readonly key: string; readonly url: string } | { readonly key: string; readonly path: string } {
  const key = job.scene.key;
  if (key === null) throw new SceneError('This job has no scene the agent can fetch.');
  if (job.scene.url !== null) return { key, url: job.scene.url };
  const scheme = sceneKeyScheme(key);
  if (scheme === null) throw new SceneError('The server sent this scene without a download link. Is the R2 bucket configured on the server (S3_* variables)?');
  if (scheme !== 'file') throw new SceneError(`This agent cannot fetch scenes from "${scheme}".`);
  if (!options.allowLocalScenes) throw new SceneError('Local scenes (file:) are turned off on this machine: allowLocalScenes is false.');
  const path = fileKeyPath(key, options.windows);
  if (path === null) throw new SceneError(`The scene key is not an absolute file path: ${key}`);
  return { key, path };
}

/**
 * As cópias em andamento NESTE agente, por pasta do cache. Desde o marco 5 o agente roda duas
 * tarefas ao mesmo tempo (o probe ao lado do render), e as duas podem pedir a mesma cena: a segunda
 * espera a primeira e usa a cópia dela — duas cópias na mesma pasta `.partial-<pid>` apagariam uma à
 * outra.
 */
const preparing = new Map<string, Promise<void>>();

export async function prepareScene(job: ClaimedTask['job'], options: PrepareOptions): Promise<PreparedScene> {
  const started = Date.now();
  const source = sceneSource(job, options);
  const key = source.key;

  const scenes = join(options.workDir, 'scenes');
  const dir = join(scenes, sceneCacheId(key, job.scene.hash));
  // Segura a pasta antes de qualquer `await`: abrir espaço (`disk.ts`) não apaga o que vai ser usado.
  const release = holdDir(dir);
  try {
    return await prepareHeld(job, source, dir, release, started, options);
  } catch (error) {
    release();
    if (error instanceof NoSpaceError || !isNoSpace(error)) throw error;
    throw new NoSpaceError(`The disk of this machine filled up while preparing the scene (${error instanceof Error ? error.message : String(error)}).`, 'the disk filled up');
  }
}

async function prepareHeld(
  job: ClaimedTask['job'],
  source: ReturnType<typeof sceneSource>,
  dir: string,
  release: () => void,
  started: number,
  options: PrepareOptions,
): Promise<PreparedScene> {
  const key = source.key;
  // Espera a cópia desta cena que outra tarefa deste agente está fazendo; da conferência até a
  // marca abaixo não há `await`, então ninguém entra no meio.
  for (let pending = preparing.get(dir); pending !== undefined; pending = preparing.get(dir)) await pending;
  let finished = (): void => undefined;
  preparing.set(
    dir,
    new Promise<void>((resolve) => {
      finished = resolve;
    }),
  );
  try {
    const cached = await cachedScene(dir);
    if (cached !== null) {
      await touch(join(dir, READY_MARKER));
      return { dir, file: cached, reused: true, seconds: (Date.now() - started) / 1000, release };
    }

    // Uma cópia pela metade (o agente morreu copiando) não serve: some, e a cópia recomeça.
    await rm(dir, { recursive: true, force: true });
    const staging = `${dir}.partial-${process.pid}`;
    await rm(staging, { recursive: true, force: true });
    try {
      const stagedFile = 'url' in source ? await downloadScene(job, source.url, key, staging, options) : await copyLocalScene(source.path, staging, job.scene.file, expectedSha256(job.scene.hash), options);
      const inside = relative(staging, stagedFile).split(sep).join('/');
      await writeFile(join(staging, READY_MARKER), `${JSON.stringify({ key, hash: job.scene.hash, file: inside, copiedAt: new Date().toISOString() }, null, 2)}\n`);
      await rename(staging, dir);
      return { dir, file: join(dir, ...inside.split('/')), reused: false, seconds: (Date.now() - started) / 1000, release };
    } catch (error) {
      await rm(staging, { recursive: true, force: true });
      throw error;
    }
  } finally {
    preparing.delete(dir);
    finished();
  }
}
