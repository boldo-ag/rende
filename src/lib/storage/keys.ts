/**
 * ONDE CADA BYTE MORA NO BUCKET — o desenho das chaves, em funções puras (o desenho do
 * `src/lib/storage/keys.ts` de outro app nosso, 13/10/2026: `safeFileName` e o plano das partes vieram de
 * lá; as chaves são as do Rende).
 *
 * Um bucket só (`rende`), cinco prefixos, e uma regra do R2 apaga tudo com mais de 30 dias:
 *
 *   cenas/<id do job>/<arquivo>          o `.zip` (ou o `.c4d` solto) que o artista mandou
 *   thumbs/<id do job>.jpg               o preview que o C4D guarda no `.c4d` (byte 45)
 *   frames/job-<número>/<caminho>        as saídas das tarefas (a imagem principal e `AOV/…`)
 *   previews/job-<número>/<id>.webp      a miniatura de um frame, para o card da página do job (16/10/2026)
 *   backups/rende-<data>.dump            o `pg_dump -Fc` do banco, de hora em hora (o worker)
 *
 * O banco guarda só a chave; este arquivo é o único que monta uma. NENHUMA chave sai de texto de
 * gente sem passar por aqui: o nome do arquivo vira `safeFileName`, e o caminho de uma saída tem
 * que ser relativo e sem `..` (`isSafeRelativePath`, o mesmo do protocolo do agente) — nada de
 * escrever fora do prefixo do job.
 */

import { isSafeRelativePath } from '@/lib/agent/protocol';

export const SCENES_PREFIX = 'cenas/';
export const THUMBS_PREFIX = 'thumbs/';
export const FRAMES_PREFIX = 'frames/';
export const BACKUPS_PREFIX = 'backups/';
export const PREVIEWS_PREFIX = 'previews/';
/** Os frames dos testes de receita (21/12/2026): `recipe-tests/<id do teste>/<arquivo>`. */
export const RECIPE_TESTS_PREFIX = 'recipe-tests/';

/** Tudo que o Rende escreve no bucket. Outra coisa ali é de outra pessoa (`worker/cli/bucket.ts` recusa). */
export const ALL_PREFIXES: readonly string[] = [SCENES_PREFIX, THUMBS_PREFIX, FRAMES_PREFIX, BACKUPS_PREFIX, PREVIEWS_PREFIX, RECIPE_TESTS_PREFIX];

/** O S3 aceita chave de até 1024 bytes; a folga fica para o prefixo. */
const MAX_KEY_BYTES = 1000;

/** O id de um job (cuid): só minúsculas e dígitos. É o que garante uma pasta por job. */
export function isSafeId(id: string): boolean {
  return /^[a-z0-9]{8,64}$/u.test(id);
}

function requireId(id: string): string {
  if (!isSafeId(id)) throw new Error(`"${id}" is not a job id.`);
  return id;
}

/**
 * Nome de arquivo seguro para chave (copiado de outro app nosso): sem barra, sem acento, sem espaço. Mantém
 * letras, números, `.`, `-`, `_` e `+`; espaço vira `_`; a extensão sobrevive em minúsculas.
 */
export function safeFileName(name: string): string {
  const base = name.split(/[\\/]/u).pop() ?? '';
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/gu, '') : '';
  const cleanStem = stem
    .normalize('NFD')
    .replace(/[̀-ͯ]/gu, '')
    .replace(/\s+/gu, '_')
    .replace(/[^A-Za-z0-9._+-]/gu, '')
    .replace(/_+/gu, '_')
    .replace(/^[._-]+|[._-]+$/gu, '')
    .slice(0, 120);
  const finalStem = cleanStem === '' ? 'scene' : cleanStem;
  return ext === '' ? finalStem : `${finalStem}.${ext}`;
}

/** A cena que o artista mandou: `cenas/<id do job>/<arquivo>`. */
export function sceneKey(jobId: string, fileName: string): string {
  return `${SCENES_PREFIX}${requireId(jobId)}/${safeFileName(fileName)}`;
}

/** O preview da cena: `thumbs/<id do job>.jpg`. */
export function thumbKey(jobId: string): string {
  return `${THUMBS_PREFIX}${requireId(jobId)}.jpg`;
}

function hasControlCharacter(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** A pasta das saídas de um job no bucket: `frames/job-12/`. */
export function framesPrefix(jobNumber: number): string {
  if (!Number.isSafeInteger(jobNumber) || jobNumber < 1) throw new Error(`${jobNumber} is not a job number.`);
  return `${FRAMES_PREFIX}job-${jobNumber}/`;
}

/**
 * Uma saída de tarefa: `frames/job-12/rende-teste0001.png`, `frames/job-12/AOV/…`. O caminho é o
 * relativo à pasta do job no agente (a barra do Windows vira `/`); `null` quando ele não serve
 * (absoluto, com `..`, comprido demais, com caractere de controle).
 */
export function frameKey(jobNumber: number, relativeName: string): string | null {
  if (!isSafeRelativePath(relativeName) || hasControlCharacter(relativeName)) return null;
  const key = `${framesPrefix(jobNumber)}${relativeName.replace(/\\/gu, '/')}`;
  return new TextEncoder().encode(key).length > MAX_KEY_BYTES ? null : key;
}

/**
 * A miniatura de um frame (`src/lib/jobs/frame-preview.ts`): `previews/job-25/<id da saída>.webp`. Fora de
 * `frames/` de propósito: o zip e a entrega leem as saídas do banco, mas nada que liste a pasta do job
 * pode achar uma miniatura no meio dos frames.
 */
export function previewKey(jobNumber: number, outputId: string): string {
  if (!Number.isSafeInteger(jobNumber) || jobNumber < 1) throw new Error(`${jobNumber} is not a job number.`);
  return `${PREVIEWS_PREFIX}job-${jobNumber}/${requireId(outputId)}.webp`;
}

/** O backup do banco: `backups/rende-2026-10-13T140000Z.dump` (UTC, um por hora). */
export function backupKey(now: Date): string {
  const stamp = now.toISOString().replace(/\.\d{3}Z$/u, 'Z').replace(/:/gu, '');
  return `${BACKUPS_PREFIX}rende-${stamp}.dump`;
}

// ─────────────────────────── O tipo de cada saída ───────────────────────────

const IMAGE_TYPES: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  exr: 'image/x-exr',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  tga: 'image/x-tga',
  bmp: 'image/bmp',
  psd: 'image/vnd.adobe.photoshop',
  hdr: 'image/vnd.radiance',
  dpx: 'image/x-dpx',
};

/** O `Content-Type` de uma saída pelo nome (o resto é `application/octet-stream`). */
export function outputContentType(name: string): string {
  const dot = name.lastIndexOf('.');
  return (dot < 0 ? undefined : IMAGE_TYPES[name.slice(dot + 1).toLowerCase()]) ?? 'application/octet-stream';
}

/** O navegador mostra esta saída (PNG, JPEG)? EXR e o resto aparecem só pelo nome. */
export function isBrowserImage(name: string): boolean {
  const type = outputContentType(name);
  return type === 'image/png' || type === 'image/jpeg';
}

// ─────────────────────────── Upload em partes (de outro app nosso) ───────────────────────────

/** O S3 exige parte de no mínimo 5 MiB (menos a última) e no máximo 10 000 partes. */
export const MIN_PART_BYTES = 5 * 1024 * 1024;
export const MAX_PARTS = 10_000;
/** 16 MiB (a especificação do marco 4): uma parte que falha custa pouco refazer. */
export const DEFAULT_PART_BYTES = 16 * 1024 * 1024;

/**
 * Quantas partes, de que tamanho. O tamanho cresce sozinho para arquivo gigante: uma cena de 500 GB
 * não cabe em 10 000 partes de 16 MiB.
 */
export function planParts(sizeBytes: number, preferredPartBytes = DEFAULT_PART_BYTES): { partBytes: number; parts: number } {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) return { partBytes: MIN_PART_BYTES, parts: 1 };
  let partBytes = Math.max(MIN_PART_BYTES, preferredPartBytes);
  while (Math.ceil(sizeBytes / partBytes) > MAX_PARTS) partBytes *= 2;
  return { partBytes, parts: Math.ceil(sizeBytes / partBytes) };
}

/** O frame de um teste de receita (21/12/2026): `recipe-tests/<id>/<arquivo>`, e a miniatura ao lado. */
export function recipeTestKey(testId: string, name: string): string {
  return `${RECIPE_TESTS_PREFIX}${requireId(testId)}/${safeFileName(name)}`;
}

export function recipeTestPreviewKey(testId: string): string {
  return `${RECIPE_TESTS_PREFIX}${requireId(testId)}/preview.webp`;
}
