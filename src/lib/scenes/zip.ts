/**
 * O ÍNDICE DE UM .ZIP, lido aos pedaços — puro, sobre bytes. É o que deixa o NAVEGADOR listar os
 * `.c4d` de um zip de vários GB e ler só o começo de um deles (o preview, `c4d-preview.ts`) sem
 * carregar o arquivo: quem lê os pedaços do disco é `src/lib/client/scene-file.ts`.
 *
 *   1. o fim do arquivo (`zipTailLength` bytes) tem o "end of central directory" — ou, num ZIP64
 *      (zip de mais de 4 GB, ou de mais de 65 mil arquivos), o localizador do registro ZIP64;
 *   2. o diretório central lista cada entrada: nome, método, tamanhos e onde ela começa;
 *   3. o cabeçalho local (30 bytes + nome + extra) diz onde os dados da entrada começam.
 *
 * Os nomes são decodificados como o agente decodifica ao extrair (`agent/unzip.ts`): UTF-8 com o
 * bit 11; sem ele, UTF-8 se os bytes forem UTF-8 válido (o Finder), senão CP437 (o Windows antigo).
 * Tem que ser igual: o `.c4d` escolhido aqui é o caminho que o agente procura na pasta extraída.
 */

export class ZipReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipReadError';
  }
}

const EOCD = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_EOCD = 0x06064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

const EOCD_SIZE = 22;
const ZIP64_LOCATOR_SIZE = 20;
/** O registro ZIP64 do fim (sem o extra, que ninguém usa). */
export const ZIP64_RECORD_SIZE = 56;
/** O cabeçalho local, sem o nome e o extra. */
export const LOCAL_HEADER_SIZE = 30;

/** Onde mora o diretório central. */
export interface ZipDirectory {
  readonly count: number;
  readonly offset: number;
  readonly size: number;
}

export interface ZipEntryInfo {
  readonly name: string;
  /** 0 guardado, 8 Deflate. */
  readonly method: number;
  readonly flags: number;
  readonly compressedSize: number;
  readonly size: number;
  readonly localOffset: number;
  readonly isDirectory: boolean;
}

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** Quantos bytes do fim ler para achar o fim do zip (o comentário pode ter até 64 KB). */
export function zipTailLength(fileSize: number): number {
  return Math.min(fileSize, EOCD_SIZE + 0xffff + ZIP64_LOCATOR_SIZE);
}

/**
 * O fim do zip, a partir dos últimos bytes do arquivo (`tail`, que começa em `tailStart`): o
 * diretório central, ou — num ZIP64 — onde ler o registro ZIP64 (`readZip64Record`).
 */
export function readEndOfZip(tail: Uint8Array, tailStart: number): { readonly directory: ZipDirectory } | { readonly zip64RecordAt: number } {
  if (tail.length < EOCD_SIZE) throw new ZipReadError('This is not a zip file.');
  const data = view(tail);
  let at = -1;
  for (let i = tail.length - EOCD_SIZE; i >= 0; i -= 1) {
    if (data.getUint32(i, true) === EOCD) {
      at = i;
      break;
    }
  }
  if (at < 0) throw new ZipReadError('This is not a zip file (no end-of-central-directory record).');
  const count = data.getUint16(at + 10, true);
  const size = data.getUint32(at + 12, true);
  const offset = data.getUint32(at + 16, true);
  if (count !== 0xffff && size !== 0xffffffff && offset !== 0xffffffff) return { directory: { count, offset, size } };
  const locator = at - ZIP64_LOCATOR_SIZE;
  if (locator < 0 || data.getUint32(locator, true) !== ZIP64_LOCATOR) throw new ZipReadError('The ZIP64 record of this zip is missing.');
  const recordAt = Number(data.getBigUint64(locator + 8, true));
  if (recordAt < 0 || recordAt >= tailStart + at) throw new ZipReadError('The ZIP64 record of this zip is damaged.');
  return { zip64RecordAt: recordAt };
}

/** O diretório central de um ZIP64, do registro do fim (`ZIP64_RECORD_SIZE` bytes). */
export function readZip64Record(record: Uint8Array): ZipDirectory {
  if (record.length < ZIP64_RECORD_SIZE) throw new ZipReadError('The ZIP64 record of this zip is damaged.');
  const data = view(record);
  if (data.getUint32(0, true) !== ZIP64_EOCD) throw new ZipReadError('The ZIP64 record of this zip is damaged.');
  return { count: Number(data.getBigUint64(32, true)), size: Number(data.getBigUint64(40, true)), offset: Number(data.getBigUint64(48, true)) };
}

// ─────────────────────────────── Os nomes ───────────────────────────────

/** A metade de cima do CP437 (0x80–0xFF), o código de página dos zips antigos do Windows (o mesmo de `agent/unzip.ts`). */
const CP437_HIGH =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';

function decodeName(bytes: Uint8Array, flags: number): string {
  if (flags & 0x800) return new TextDecoder('utf-8').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    let out = '';
    for (const byte of bytes) out += byte < 0x80 ? String.fromCharCode(byte) : (CP437_HIGH[byte - 0x80] ?? '?');
    return out;
  }
}

// ─────────────────────────────── O diretório central ───────────────────────────────

/** As entradas do diretório central (os `size` bytes que começam em `offset`). */
export function readCentralDirectory(bytes: Uint8Array, count: number): ZipEntryInfo[] {
  const data = view(bytes);
  const entries: ZipEntryInfo[] = [];
  let at = 0;
  for (let n = 0; n < count; n += 1) {
    if (at + 46 > bytes.length || data.getUint32(at, true) !== CENTRAL) throw new ZipReadError('The central directory of this zip is damaged.');
    const flags = data.getUint16(at + 8, true);
    const method = data.getUint16(at + 10, true);
    let compressedSize = data.getUint32(at + 20, true);
    let size = data.getUint32(at + 24, true);
    const nameLength = data.getUint16(at + 28, true);
    const extraLength = data.getUint16(at + 30, true);
    const commentLength = data.getUint16(at + 32, true);
    let localOffset = data.getUint32(at + 42, true);
    if (at + 46 + nameLength + extraLength > bytes.length) throw new ZipReadError('The central directory of this zip is damaged.');
    const name = decodeName(bytes.subarray(at + 46, at + 46 + nameLength), flags);

    // ZIP64: os campos cheios (0xFFFFFFFF) vêm no extra 0x0001, nesta ordem.
    let extraAt = at + 46 + nameLength;
    const extraEnd = extraAt + extraLength;
    while (extraAt + 4 <= extraEnd) {
      const id = data.getUint16(extraAt, true);
      const length = data.getUint16(extraAt + 2, true);
      if (id === 0x0001) {
        let field = extraAt + 4;
        if (size === 0xffffffff) {
          size = Number(data.getBigUint64(field, true));
          field += 8;
        }
        if (compressedSize === 0xffffffff) {
          compressedSize = Number(data.getBigUint64(field, true));
          field += 8;
        }
        if (localOffset === 0xffffffff) localOffset = Number(data.getBigUint64(field, true));
      }
      extraAt += 4 + length;
    }
    entries.push({ name, method, flags, compressedSize, size, localOffset, isDirectory: name.endsWith('/') || name.endsWith('\\') });
    at = extraEnd + commentLength;
  }
  return entries;
}

/** Onde os dados da entrada começam, a partir dos 30 bytes do cabeçalho local dela. */
export function localDataStart(localHeader: Uint8Array, localOffset: number): number {
  if (localHeader.length < LOCAL_HEADER_SIZE) throw new ZipReadError('The zip is truncated.');
  const data = view(localHeader);
  if (data.getUint32(0, true) !== LOCAL) throw new ZipReadError('An entry of the zip is damaged (no local header).');
  return localOffset + LOCAL_HEADER_SIZE + data.getUint16(26, true) + data.getUint16(28, true);
}
