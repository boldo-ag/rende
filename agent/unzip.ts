/**
 * EXTRAIR UM .ZIP — sem dependência e sem chamar programa do sistema: a VM Linux pode não ter
 * `unzip`, e o `tar` do Linux não abre zip. Só o `node:zlib` (que o Bun também tem).
 *
 * O que vale: arquivos "guardados" (método 0) e "comprimidos" (Deflate, método 8), que é o que o
 * Finder, o Windows e o 7-Zip fazem por padrão; ZIP64 (cena de mais de 4 GB, ou mais de 65 mil
 * arquivos); nomes em UTF-8, e em CP437 (o padrão antigo do Windows) quando não são UTF-8.
 *
 * O que NÃO entra: arquivo criptografado, outro método de compressão (a frase pede para zipar de
 * novo com Deflate), link simbólico (pulado), e — a trava de segurança — caminho que sai da pasta
 * ("zip slip": `../`, caminho absoluto, letra de disco). As pastas `__MACOSX/` e os `.DS_Store` que
 * o Finder põe no zip são pulados. Cada arquivo tem o CRC e o tamanho conferidos.
 */

import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, writeFile, type FileHandle } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Transform, type TransformCallback } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createInflateRaw } from 'node:zlib';

export class ZipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipError';
  }
}

const EOCD = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_EOCD = 0x06064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

export interface ZipEntry {
  readonly name: string;
  readonly method: number;
  readonly flags: number;
  readonly crc32: number;
  readonly compressedSize: number;
  readonly size: number;
  readonly localOffset: number;
  readonly isDirectory: boolean;
  readonly isSymlink: boolean;
}

// ─────────────────────────────── CRC-32 ───────────────────────────────

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array, previous = 0): number {
  let crc = (previous ^ 0xffffffff) >>> 0;
  for (const byte of data) crc = ((CRC_TABLE[(crc ^ byte) & 0xff] as number) ^ (crc >>> 8)) >>> 0;
  return (crc ^ 0xffffffff) >>> 0;
}

/** Conta o CRC e o tamanho do que passa por ele. */
class Checksum extends Transform {
  crc = 0;
  size = 0;
  override _transform(chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback): void {
    this.crc = crc32(chunk, this.crc);
    this.size += chunk.length;
    done(null, chunk);
  }
}

// ─────────────────────────────── Os nomes ───────────────────────────────

/** A metade de cima do CP437 (0x80–0xFF), o código de página dos zips antigos do Windows. */
const CP437_HIGH =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';

export function decodeCp437(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += byte < 0x80 ? String.fromCharCode(byte) : (CP437_HIGH[byte - 0x80] ?? '?');
  return out;
}

const UTF8 = new TextDecoder('utf-8', { fatal: true });

/** UTF-8 com o bit 11 ligado; sem ele, UTF-8 se os bytes forem UTF-8 válido (o Finder), senão CP437. */
export function decodeName(bytes: Uint8Array, flags: number): string {
  if (flags & 0x800) return new TextDecoder('utf-8').decode(bytes);
  try {
    return UTF8.decode(bytes);
  } catch {
    return decodeCp437(bytes);
  }
}

/**
 * O caminho seguro de uma entrada, relativo à pasta de destino, com `/`; `null` para pular
 * (`__MACOSX/`, `.DS_Store`, a raiz). Caminho que sairia da pasta é erro, e nada é extraído.
 */
export function safeEntryPath(name: string): string | null {
  const normalized = name.replace(/\\/gu, '/');
  if (normalized.startsWith('/') || /^[A-Za-z]:/u.test(normalized) || normalized.includes('\0')) {
    throw new ZipError(`The zip has an unsafe path: "${name}".`);
  }
  const parts = normalized.split('/').filter((part) => part !== '' && part !== '.');
  if (parts.some((part) => part === '..')) throw new ZipError(`The zip has an unsafe path: "${name}".`);
  if (parts.length === 0 || parts[0] === '__MACOSX' || parts[parts.length - 1] === '.DS_Store') return null;
  return parts.join('/');
}

// ─────────────────────────────── O diretório central ───────────────────────────────

async function readAt(file: FileHandle, length: number, position: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await file.read(buffer, 0, length, position);
  if (bytesRead !== length) throw new ZipError('The zip file is truncated.');
  return buffer;
}

/** O valor de 64 bits do ZIP64, como `number` (até 9 PB, sobra). */
function u64(buffer: Buffer, offset: number): number {
  return Number(buffer.readBigUInt64LE(offset));
}

export async function readZipEntries(path: string): Promise<ZipEntry[]> {
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    if (size < 22) throw new ZipError('This is not a zip file.');
    const tailLength = Math.min(size, 22 + 0xffff);
    const tailStart = size - tailLength;
    const tail = await readAt(file, tailLength, tailStart);
    let eocd = -1;
    for (let i = tailLength - 22; i >= 0; i -= 1) {
      if (tail.readUInt32LE(i) === EOCD) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new ZipError('This is not a zip file (no end-of-central-directory record).');

    let count = tail.readUInt16LE(eocd + 10);
    let directorySize = tail.readUInt32LE(eocd + 12);
    let directoryOffset = tail.readUInt32LE(eocd + 16);
    if (count === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
      const locatorAt = tailStart + eocd - 20;
      const locator = locatorAt >= 0 ? await readAt(file, 20, locatorAt) : null;
      if (locator === null || locator.readUInt32LE(0) !== ZIP64_LOCATOR) throw new ZipError('The ZIP64 record of this zip is missing.');
      const record = await readAt(file, 56, u64(locator, 8));
      if (record.readUInt32LE(0) !== ZIP64_EOCD) throw new ZipError('The ZIP64 record of this zip is damaged.');
      count = u64(record, 32);
      directorySize = u64(record, 40);
      directoryOffset = u64(record, 48);
    }

    const directory = await readAt(file, directorySize, directoryOffset);
    const entries: ZipEntry[] = [];
    let at = 0;
    for (let n = 0; n < count; n += 1) {
      if (at + 46 > directory.length || directory.readUInt32LE(at) !== CENTRAL) throw new ZipError('The central directory of this zip is damaged.');
      const madeBy = directory.readUInt16LE(at + 4);
      const flags = directory.readUInt16LE(at + 8);
      const method = directory.readUInt16LE(at + 10);
      const crc = directory.readUInt32LE(at + 16);
      let compressedSize = directory.readUInt32LE(at + 20);
      let uncompressedSize = directory.readUInt32LE(at + 24);
      const nameLength = directory.readUInt16LE(at + 28);
      const extraLength = directory.readUInt16LE(at + 30);
      const commentLength = directory.readUInt16LE(at + 32);
      const externalAttributes = directory.readUInt32LE(at + 38);
      let localOffset = directory.readUInt32LE(at + 42);
      const name = decodeName(directory.subarray(at + 46, at + 46 + nameLength), flags);

      // ZIP64: os campos cheios (0xFFFFFFFF) vêm no extra 0x0001, nesta ordem.
      let extraAt = at + 46 + nameLength;
      const extraEnd = extraAt + extraLength;
      while (extraAt + 4 <= extraEnd) {
        const id = directory.readUInt16LE(extraAt);
        const length = directory.readUInt16LE(extraAt + 2);
        if (id === 0x0001) {
          let field = extraAt + 4;
          if (uncompressedSize === 0xffffffff) {
            uncompressedSize = u64(directory, field);
            field += 8;
          }
          if (compressedSize === 0xffffffff) {
            compressedSize = u64(directory, field);
            field += 8;
          }
          if (localOffset === 0xffffffff) localOffset = u64(directory, field);
        }
        extraAt += 4 + length;
      }

      const unixMode = madeBy >> 8 === 3 ? externalAttributes >>> 16 : 0;
      entries.push({
        name,
        method,
        flags,
        crc32: crc,
        compressedSize,
        size: uncompressedSize,
        localOffset,
        isDirectory: name.endsWith('/') || name.endsWith('\\'),
        isSymlink: (unixMode & 0o170000) === 0o120000,
      });
      at = extraEnd + commentLength;
    }
    return entries;
  } finally {
    await file.close();
  }
}

// ─────────────────────────────── Extrair ───────────────────────────────

export interface ExtractResult {
  readonly files: number;
  readonly bytes: number;
}

/** Extrai o zip inteiro em `destination` (que já existe). Confere tudo antes de escrever o primeiro arquivo. */
export async function extractZip(path: string, destination: string): Promise<ExtractResult> {
  const entries = await readZipEntries(path);
  const plan = entries.map((entry) => ({ entry, relative: safeEntryPath(entry.name) }));
  for (const { entry, relative } of plan) {
    if (relative === null || entry.isDirectory || entry.isSymlink) continue;
    if (entry.flags & 0x1) throw new ZipError(`"${entry.name}" in the zip is encrypted; send it without a password.`);
    if (entry.method !== 0 && entry.method !== 8) throw new ZipError(`"${entry.name}" uses compression method ${entry.method}; zip the scene again with the standard (Deflate) compression.`);
  }

  const file = await open(path, 'r');
  let files = 0;
  let bytes = 0;
  try {
    for (const { entry, relative } of plan) {
      if (relative === null || entry.isSymlink) continue;
      const target = join(destination, ...relative.split('/'));
      if (entry.isDirectory) {
        await mkdir(target, { recursive: true });
        continue;
      }
      const header = await readAt(file, 30, entry.localOffset);
      if (header.readUInt32LE(0) !== LOCAL) throw new ZipError(`"${entry.name}" in the zip is damaged (no local header).`);
      const dataStart = entry.localOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
      await mkdir(dirname(target), { recursive: true });
      const checksum = new Checksum();
      if (entry.compressedSize === 0) {
        await writeFile(target, new Uint8Array(0));
      } else {
        const source = createReadStream(path, { start: dataStart, end: dataStart + entry.compressedSize - 1 });
        if (entry.method === 8) await pipeline(source, createInflateRaw(), checksum, createWriteStream(target));
        else await pipeline(source, checksum, createWriteStream(target));
      }
      if (checksum.size !== entry.size || checksum.crc !== entry.crc32) throw new ZipError(`"${entry.name}" in the zip is damaged (size or CRC does not match).`);
      files += 1;
      bytes += checksum.size;
    }
  } finally {
    await file.close();
  }
  return { files, bytes };
}
