/**
 * A CENA QUE O ARTISTA SOLTOU, lida no navegador ANTES de subir — sem carregar o arquivo: um zip de
 * vários GB é lido aos pedaços (`Blob.slice`).
 *
 *   - um `.c4d` solto: os primeiros bytes dão o preview (`src/lib/scenes/c4d-preview.ts`);
 *   - um `.zip`: o índice (`src/lib/scenes/zip.ts`) lista os `.c4d`, a regra da farm antiga escolhe
 *     um (`pickSceneFile`), e o preview de cada um sai inflando SÓ o começo da entrada
 *     (`DecompressionStream('deflate-raw')`, parado assim que o JPEG inteiro saiu).
 *
 * O thumb aparece na tela na hora, antes de o upload começar. Tudo aqui também roda no Node (os
 * testes): `Blob` e `DecompressionStream` são do runtime.
 */

import { c4dPreviewEnd, C4D_PREVIEW_OFFSET, extractC4dPreview, MAX_C4D_PREVIEW_BYTES } from '@/lib/scenes/c4d-preview';
import { upscaleImagesOfZip } from '@/lib/jobs/upscale-names';
import { C4D_SCENES, extensionOf, extensionsText, pickSceneFile, sceneCandidates, sceneUploadKind } from '@/lib/scenes/names';
import { LOCAL_HEADER_SIZE, localDataStart, readCentralDirectory, readEndOfZip, readZip64Record, ZIP64_RECORD_SIZE, ZipReadError, zipTailLength, type ZipEntryInfo } from '@/lib/scenes/zip';

/** O arquivo, como o navegador o entrega (um `File`) — ou um `Blob` com nome, no teste. */
export interface NamedBlob extends Blob {
  readonly name: string;
}

export interface SceneFileReading {
  readonly kind: 'zip' | 'scene';
  /** Os `.c4d` que podem ser a cena (um só, no `.c4d` solto). */
  readonly scenes: readonly string[];
  /** O que a regra escolheu (o artista pode trocar). */
  readonly defaultScene: string;
  /** O JPEG do preview daquele `.c4d`, ou `null` (a cena não tem, ou não deu para ler). */
  readonly preview: (scene: string) => Promise<Uint8Array | null>;
}

/** A frase de por que o arquivo não serve (o resto do erro é do navegador). */
export class SceneFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SceneFileError';
  }
}

/** Quanto do começo comprimido de uma entrada ler, no máximo, atrás do preview. */
const MAX_COMPRESSED_READ = MAX_C4D_PREVIEW_BYTES * 2 + 64 * 1024;
const CHUNK = 64 * 1024;

async function bytesOf(blob: Blob, start: number, end: number): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await blob.slice(start, end).arrayBuffer());
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/** O preview de um `.c4d` que está inteiro no `blob` (o `.c4d` solto, ou uma entrada guardada do zip). */
async function previewFromPlain(blob: Blob, start: number, available: number): Promise<Uint8Array | null> {
  const head = await bytesOf(blob, start, start + Math.min(available, C4D_PREVIEW_OFFSET));
  const end = c4dPreviewEnd(head);
  if (end === null || end > available) return null;
  return extractC4dPreview(await bytesOf(blob, start, start + end));
}

/**
 * Infla só o começo de uma entrada Deflate, até o JPEG do preview sair inteiro — e para. O que sobra
 * do arquivo nem é lido.
 */
async function inflatePrefix(blob: Blob, start: number, compressedSize: number): Promise<Uint8Array | null> {
  const stream = new DecompressionStream('deflate-raw');
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();
  const limit = Math.min(compressedSize, MAX_COMPRESSED_READ);
  let stop = false;
  const feeding = (async () => {
    for (let at = 0; at < limit && !stop; at += CHUNK) {
      await writer.ready;
      await writer.write(await bytesOf(blob, start + at, start + Math.min(limit, at + CHUNK)));
    }
    if (!stop) await writer.close();
  })().catch(() => undefined);

  let out: Uint8Array = new Uint8Array(0);
  let target = C4D_PREVIEW_OFFSET;
  try {
    while (out.length < target) {
      const { value, done } = await reader.read();
      if (done || value === undefined) break;
      out = concat(out, value);
      if (target === C4D_PREVIEW_OFFSET && out.length >= C4D_PREVIEW_OFFSET) {
        const end = c4dPreviewEnd(out);
        if (end === null) break;
        target = end;
      }
    }
  } catch {
    // Um começo de stream que não infla: sem preview, e o envio segue.
  } finally {
    stop = true;
    await reader.cancel().catch(() => undefined);
    await writer.abort().catch(() => undefined);
    await feeding;
  }
  return out.length >= target && target > C4D_PREVIEW_OFFSET ? extractC4dPreview(out) : null;
}

/** O índice do zip (as entradas), lendo só o fim e o diretório central. */
async function zipEntries(file: Blob): Promise<ZipEntryInfo[]> {
  const tailLength = zipTailLength(file.size);
  const tailStart = file.size - tailLength;
  const end = readEndOfZip(await bytesOf(file, tailStart, file.size), tailStart);
  const directory = 'directory' in end ? end.directory : readZip64Record(await bytesOf(file, end.zip64RecordAt, end.zip64RecordAt + ZIP64_RECORD_SIZE));
  if (directory.offset + directory.size > file.size) throw new ZipReadError('The zip file is truncated.');
  return readCentralDirectory(await bytesOf(file, directory.offset, directory.offset + directory.size), directory.count);
}

async function previewFromZip(file: Blob, entry: ZipEntryInfo): Promise<Uint8Array | null> {
  if (entry.flags & 0x1) return null;
  const start = localDataStart(await bytesOf(file, entry.localOffset, entry.localOffset + LOCAL_HEADER_SIZE), entry.localOffset);
  if (entry.method === 0) return previewFromPlain(file, start, entry.size);
  if (entry.method === 8) return inflatePrefix(file, start, entry.compressedSize);
  return null;
}

/**
 * O zip de IMAGENS do job avulso de upscale (marco 10): as imagens da raiz, em ordem alfabética
 * (`upscaleImagesOfZip`, a mesma regra do servidor). Lê só o índice do zip, nada de inflar.
 */
export async function readImagesZip(file: NamedBlob): Promise<string[]> {
  if (!/\.zip$/iu.test(file.name)) throw new SceneFileError('Send a .zip with the images (PNG, JPG or WebP) at the top of it.');
  let entries: ZipEntryInfo[];
  try {
    entries = await zipEntries(file);
  } catch (error) {
    throw new SceneFileError(error instanceof ZipReadError ? error.message : "This zip can't be read.");
  }
  const images = upscaleImagesOfZip(entries.filter((entry) => !entry.isDirectory).map((entry) => entry.name));
  if (images.length === 0) throw new SceneFileError('There is no PNG, JPG or WebP image at the top of this zip (images inside folders do not count).');
  return images;
}

/** Lê o arquivo solto: o tipo, os `.c4d` e quem dá o preview de cada um. */
export async function readSceneFile(file: NamedBlob, extensions: readonly string[] = C4D_SCENES): Promise<SceneFileReading> {
  const kind = sceneUploadKind(file.name, extensions);
  if (kind === null) throw new SceneFileError(`Send a .zip (the scene folder, zipped) or a ${extensionsText(extensions)} file.`);
  // O preview só sai do `.c4d` (o JPEG que ele guarda); as outras cenas sobem sem.
  const preview = (scene: string): boolean => extensionOf(scene) === '.c4d';
  if (kind === 'scene') {
    return { kind, scenes: [file.name], defaultScene: file.name, preview: () => (preview(file.name) ? previewFromPlain(file, 0, file.size).catch(() => null) : Promise.resolve(null)) };
  }
  let entries: ZipEntryInfo[];
  try {
    entries = await zipEntries(file);
  } catch (error) {
    throw new SceneFileError(error instanceof ZipReadError ? error.message : "This zip can't be read.");
  }
  const byPath = new Map(entries.filter((entry) => !entry.isDirectory).map((entry) => [entry.name.replace(/\\/gu, '/'), entry]));
  const scenes = sceneCandidates([...byPath.keys()], extensions);
  const defaultScene = pickSceneFile(scenes, file.name);
  if (defaultScene === null) throw new SceneFileError(`There is no ${extensionsText(extensions)} file in this zip.`);
  return {
    kind,
    scenes,
    defaultScene,
    preview: async (scene) => {
      const entry = byPath.get(scene);
      return entry === undefined || !preview(scene) ? null : previewFromZip(file, entry).catch(() => null);
    },
  };
}
