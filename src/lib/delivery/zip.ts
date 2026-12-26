/**
 * O ZIP DA ENTREGA — guardado (sem compressão, método 0), ZIP64 quando precisa, montado em fluxo a
 * partir das saídas no R2, sem arquivo temporário e com a memória presa ao pedaço do upload.
 *
 * POR QUE UM ESCRITOR PRÓPRIO, E NÃO O `yazl` DA FARM ANTIGA: sem compressão e com o tamanho de cada
 * arquivo sabido (o `OutputFile.bytes`), o zip inteiro é CALCULÁVEL antes do primeiro byte — onde
 * começa cada cabeçalho, cada arquivo, o diretório central e o fim (`planZip`). Isso dá duas coisas
 * que um fluxo do `yazl` não dá:
 *   1. o tamanho exato do zip, que o upload retomável do Drive quer saber no começo e que a
 *      conferência no fim compara com o do Drive;
 *   2. RECOMEÇAR DE QUALQUER BYTE (`ZipReader` com um `ZipCheckpoint`): depois de uma falha, ou de o
 *      worker reiniciar no meio de 100 GB, o zip continua do byte que o Drive confirmou — o arquivo
 *      da vez é pedido ao R2 a partir do ponto certo (`Range`). O único estado que não se recalcula é
 *      o CRC-32 de cada arquivo, e ele cabe no ponto de retomada: os CRCs dos que já passaram e o CRC
 *      parcial do arquivo da vez (o CRC-32 continua de um valor parcial: `crc32(resto, parcial)`).
 *
 * O FORMATO (APPNOTE 6.3.10), conferido com o `unzip` (Info-ZIP), o `ditto` (o Archive Utility do
 * Mac), o `bsdtar`, o `zipfile` do Python e o leitor do agente (`agent/unzip.ts`):
 *   - cada arquivo: cabeçalho local com o bit 3 (o CRC vem DEPOIS, num descritor) e o bit 11 (nome
 *     em UTF-8), método 0, a data e a hora do arquivo (a hora de São Paulo, a da empresa); o
 *     conteúdo; o descritor (`PK\x07\x08`, CRC e tamanhos). É o jeito de escrever em fluxo sem ler
 *     cada arquivo duas vezes (o CRC só se sabe no fim dele);
 *   - arquivo de 4 GB ou mais: o cabeçalho local leva o extra ZIP64 e o descritor, tamanhos de 8
 *     bytes; no diretório central, o extra ZIP64 leva só os campos que estouraram (tamanho e/ou
 *     posição), e o campo de 32 bits fica 0xFFFFFFFF;
 *   - o fim: o registro ZIP64 e o localizador quando há 65.535 arquivos ou mais, ou o diretório
 *     central passa de 4 GB (o caso de todo job grande), e o fim clássico depois.
 * `forceZip64` põe tudo em ZIP64 (o teste do formato sem precisar de 4 GB).
 *
 * Os caminhos ficam como estão na pasta do job (`frames/job-<n>/<caminho>`): a imagem principal na
 * raiz e os AOVs em `AOV/`. Sem entrada de pasta: quem extrai cria `AOV/` sozinho.
 *
 * Puro de rede e de banco: quem dá os bytes de cada arquivo é `OpenEntry` (o R2, no worker).
 */

import { crc32 } from 'node:zlib';

import { FARM_TIME_ZONE } from '@/lib/timezone';

const LOCAL_SIG = 0x04034b50;
const DESCRIPTOR_SIG = 0x08074b50;
const CENTRAL_SIG = 0x02014b50;
const ZIP64_END_SIG = 0x06064b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const END_SIG = 0x06054b50;

const MAX16 = 0xffff;
const MAX32 = 0xffffffff;
/** Bit 3 (o CRC e os tamanhos vêm no descritor) e bit 11 (o nome é UTF-8). */
const FLAGS = 0x0808;
/** "Feito por" Unix (3), versão 4.5 do formato: o Mac e o Linux leem as permissões abaixo. */
const VERSION_MADE_BY = (3 << 8) | 45;
const VERSION_ZIP64 = 45;
const VERSION_PLAIN = 20;
/** `-rw-r--r--`, um arquivo comum. */
const EXTERNAL_ATTRS = (0o100644 << 16) >>> 0;

const LOCAL_FIXED = 30;
const CENTRAL_FIXED = 46;
const ZIP64_LOCAL_EXTRA = 20;
const DESCRIPTOR_PLAIN = 16;
const DESCRIPTOR_ZIP64 = 24;
const ZIP64_END_BYTES = 56;
const ZIP64_LOCATOR_BYTES = 20;
const END_BYTES = 22;

/** Um arquivo que entra no zip: o caminho dentro dele, a chave no R2, o tamanho e a data. */
export interface ZipSource {
  readonly name: string;
  readonly key: string;
  readonly size: number;
  readonly modified: Date;
}

/** Onde cada pedaço de um arquivo mora no zip. */
export interface ZipEntryPlan extends ZipSource {
  readonly index: number;
  readonly nameBytes: Uint8Array;
  readonly dosTime: number;
  readonly dosDate: number;
  /** O tamanho pede ZIP64: o extra no cabeçalho local e o descritor de 8 bytes. */
  readonly zip64Size: boolean;
  /** A posição do cabeçalho local passa de 4 GB: o extra ZIP64 do diretório central a leva. */
  readonly zip64Offset: boolean;
  readonly localOffset: number;
  readonly dataOffset: number;
  readonly dataEnd: number;
  /** Depois do descritor: onde começa o próximo arquivo. */
  readonly end: number;
  readonly centralOffset: number;
  readonly centralLength: number;
}

export interface ZipPlan {
  readonly entries: readonly ZipEntryPlan[];
  readonly centralOffset: number;
  readonly centralSize: number;
  readonly zip64End: boolean;
  /** Onde começa o fim (o registro ZIP64, ou o fim clássico). */
  readonly endOffset: number;
  readonly totalBytes: number;
  /** A soma dos arquivos (sem os cabeçalhos). */
  readonly contentBytes: number;
  readonly forceZip64: boolean;
}

/** Um zip que não se monta: nome repetido, tamanho impossível. É erro de quem chama. */
export class ZipPlanError extends Error {
  override readonly name = 'ZipPlanError';
}

/** Um arquivo do R2 que não veio como o banco diz (menor, maior): o zip não sai errado. */
export class ZipSourceError extends Error {
  override readonly name = 'ZipSourceError';
}

// ─────────────────────────────── A data do DOS ───────────────────────────────

const LOCAL = new Intl.DateTimeFormat('en-US', {
  timeZone: FARM_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

/**
 * A data e a hora no formato do DOS (o do zip, sem fuso), na hora da farm: quem extrai na
 * torre vê a hora em que o frame saiu. Fora de 1980–2107 (o que o formato cabe), a ponta.
 */
export function dosDateTime(date: Date): { readonly time: number; readonly date: number } {
  const parts: Record<string, number> = {};
  for (const part of LOCAL.formatToParts(date)) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value);
  }
  const year = parts['year'] ?? 1980;
  if (!Number.isFinite(year) || year < 1980) return { time: 0, date: (1 << 5) | 1 };
  if (year > 2107) return { time: (23 << 11) | (59 << 5) | 29, date: (127 << 9) | (12 << 5) | 31 };
  const time = ((parts['hour'] ?? 0) << 11) | ((parts['minute'] ?? 0) << 5) | ((parts['second'] ?? 0) >> 1);
  return { time, date: ((year - 1980) << 9) | ((parts['month'] ?? 1) << 5) | (parts['day'] ?? 1) };
}

// ─────────────────────────────── O plano ───────────────────────────────

const ENCODER = new TextEncoder();

/**
 * Onde cada byte do zip vai morar, e o tamanho dele. A ORDEM é a da lista (quem chama ordena: o
 * mesmo pedido de entrega tem que dar o mesmo zip, byte a byte, para retomar).
 */
export function planZip(sources: readonly ZipSource[], options: { readonly forceZip64?: boolean } = {}): ZipPlan {
  const force = options.forceZip64 === true;
  const seen = new Set<string>();
  const entries: ZipEntryPlan[] = [];
  let offset = 0;
  let contentBytes = 0;
  for (const [index, source] of sources.entries()) {
    if (source.name === '' || source.name.startsWith('/') || source.name.includes('\\')) throw new ZipPlanError(`"${source.name}" is not a relative path.`);
    if (seen.has(source.name)) throw new ZipPlanError(`"${source.name}" is in the zip twice.`);
    seen.add(source.name);
    if (!Number.isSafeInteger(source.size) || source.size < 0) throw new ZipPlanError(`"${source.name}" has an impossible size (${source.size}).`);
    const nameBytes = ENCODER.encode(source.name);
    if (nameBytes.length > MAX16) throw new ZipPlanError(`"${source.name.slice(0, 40)}…" is too long for a zip.`);
    const zip64Size = force || source.size >= MAX32;
    const zip64Offset = force || offset >= MAX32;
    const localOffset = offset;
    const dataOffset = localOffset + LOCAL_FIXED + nameBytes.length + (zip64Size ? ZIP64_LOCAL_EXTRA : 0);
    const dataEnd = dataOffset + source.size;
    const end = dataEnd + (zip64Size ? DESCRIPTOR_ZIP64 : DESCRIPTOR_PLAIN);
    const extraFields = (zip64Size ? 2 : 0) + (zip64Offset ? 1 : 0);
    const centralLength = CENTRAL_FIXED + nameBytes.length + (extraFields === 0 ? 0 : 4 + 8 * extraFields);
    const { time, date } = dosDateTime(source.modified);
    entries.push({ ...source, index, nameBytes, dosTime: time, dosDate: date, zip64Size, zip64Offset, localOffset, dataOffset, dataEnd, end, centralOffset: 0, centralLength });
    offset = end;
    contentBytes += source.size;
  }
  const centralOffset = offset;
  let cursor = centralOffset;
  const placed = entries.map((entry) => {
    const withCentral = { ...entry, centralOffset: cursor };
    cursor += entry.centralLength;
    return withCentral;
  });
  const centralSize = cursor - centralOffset;
  const zip64End = force || placed.length >= MAX16 || centralSize >= MAX32 || centralOffset >= MAX32;
  const endOffset = centralOffset + centralSize;
  const totalBytes = endOffset + (zip64End ? ZIP64_END_BYTES + ZIP64_LOCATOR_BYTES : 0) + END_BYTES;
  if (!Number.isSafeInteger(totalBytes)) throw new ZipPlanError('The zip would be too big.');
  return { entries: placed, centralOffset, centralSize, zip64End, endOffset, totalBytes, contentBytes, forceZip64: force };
}

// ─────────────────────────────── Os bytes de cada pedaço ───────────────────────────────

class Bytes {
  readonly out: Uint8Array;
  private readonly view: DataView;
  private at = 0;

  constructor(length: number) {
    this.out = new Uint8Array(length);
    this.view = new DataView(this.out.buffer);
  }

  u16(value: number): this {
    this.view.setUint16(this.at, value, true);
    this.at += 2;
    return this;
  }

  u32(value: number): this {
    this.view.setUint32(this.at, value >>> 0, true);
    this.at += 4;
    return this;
  }

  u64(value: number): this {
    this.view.setBigUint64(this.at, BigInt(value), true);
    this.at += 8;
    return this;
  }

  raw(bytes: Uint8Array): this {
    this.out.set(bytes, this.at);
    this.at += bytes.length;
    return this;
  }

  done(): Uint8Array {
    if (this.at !== this.out.length) throw new Error(`zip record: wrote ${this.at} of ${this.out.length} bytes`);
    return this.out;
  }
}

/** O cabeçalho local: CRC e tamanhos zerados (bit 3); com ZIP64, o extra com os tamanhos zerados. */
export function localHeader(entry: ZipEntryPlan): Uint8Array {
  const bytes = new Bytes(entry.dataOffset - entry.localOffset)
    .u32(LOCAL_SIG)
    .u16(entry.zip64Size ? VERSION_ZIP64 : VERSION_PLAIN)
    .u16(FLAGS)
    .u16(0)
    .u16(entry.dosTime)
    .u16(entry.dosDate)
    .u32(0)
    .u32(entry.zip64Size ? MAX32 : 0)
    .u32(entry.zip64Size ? MAX32 : 0)
    .u16(entry.nameBytes.length)
    .u16(entry.zip64Size ? ZIP64_LOCAL_EXTRA : 0)
    .raw(entry.nameBytes);
  if (entry.zip64Size) bytes.u16(0x0001).u16(16).u64(0).u64(0);
  return bytes.done();
}

/** O descritor depois do conteúdo: o CRC e os tamanhos (8 bytes cada com ZIP64). */
export function dataDescriptor(entry: ZipEntryPlan, crc: number): Uint8Array {
  const bytes = new Bytes(entry.end - entry.dataEnd).u32(DESCRIPTOR_SIG).u32(crc);
  if (entry.zip64Size) bytes.u64(entry.size).u64(entry.size);
  else bytes.u32(entry.size).u32(entry.size);
  return bytes.done();
}

/** O registro do arquivo no diretório central. */
export function centralRecord(entry: ZipEntryPlan, crc: number): Uint8Array {
  const zip64 = entry.zip64Size || entry.zip64Offset;
  const extraFields = (entry.zip64Size ? 2 : 0) + (entry.zip64Offset ? 1 : 0);
  const bytes = new Bytes(entry.centralLength)
    .u32(CENTRAL_SIG)
    .u16(VERSION_MADE_BY)
    .u16(zip64 ? VERSION_ZIP64 : VERSION_PLAIN)
    .u16(FLAGS)
    .u16(0)
    .u16(entry.dosTime)
    .u16(entry.dosDate)
    .u32(crc)
    .u32(entry.zip64Size ? MAX32 : entry.size)
    .u32(entry.zip64Size ? MAX32 : entry.size)
    .u16(entry.nameBytes.length)
    .u16(extraFields === 0 ? 0 : 4 + 8 * extraFields)
    .u16(0)
    .u16(0)
    .u16(0)
    .u32(EXTERNAL_ATTRS)
    .u32(entry.zip64Offset ? MAX32 : entry.localOffset)
    .raw(entry.nameBytes);
  if (extraFields > 0) {
    bytes.u16(0x0001).u16(8 * extraFields);
    // A ordem do APPNOTE: o tamanho original, o comprimido, e a posição do cabeçalho local.
    if (entry.zip64Size) bytes.u64(entry.size).u64(entry.size);
    if (entry.zip64Offset) bytes.u64(entry.localOffset);
  }
  return bytes.done();
}

/** O fim: o registro ZIP64 e o localizador (quando precisa) e o fim clássico. */
export function endRecords(plan: ZipPlan): Uint8Array {
  const count = plan.entries.length;
  const bytes = new Bytes(plan.totalBytes - plan.endOffset);
  if (plan.zip64End) {
    bytes
      .u32(ZIP64_END_SIG)
      .u64(ZIP64_END_BYTES - 12)
      .u16(VERSION_MADE_BY)
      .u16(VERSION_ZIP64)
      .u32(0)
      .u32(0)
      .u64(count)
      .u64(count)
      .u64(plan.centralSize)
      .u64(plan.centralOffset)
      .u32(ZIP64_LOCATOR_SIG)
      .u32(0)
      .u64(plan.endOffset)
      .u32(1);
  }
  const force = plan.forceZip64;
  const shortCount = force || count >= MAX16 ? MAX16 : count;
  bytes
    .u32(END_SIG)
    .u16(0)
    .u16(0)
    .u16(shortCount)
    .u16(shortCount)
    .u32(force || plan.centralSize >= MAX32 ? MAX32 : plan.centralSize)
    .u32(force || plan.centralOffset >= MAX32 ? MAX32 : plan.centralOffset)
    .u16(0);
  return bytes.done();
}

// ─────────────────────────────── O ponto de retomada ───────────────────────────────

/**
 * De onde o zip continua: o byte, o CRC de cada arquivo cujo conteúdo terminou até ele, e o CRC do
 * pedaço já lido do arquivo da vez (0 fora do conteúdo de um arquivo).
 */
export interface ZipCheckpoint {
  readonly offset: number;
  readonly crcs: readonly number[];
  readonly partialCrc: number;
}

export const ZIP_START: ZipCheckpoint = Object.freeze({ offset: 0, crcs: Object.freeze([]) as readonly number[], partialCrc: 0 });

/** Quantos arquivos têm o conteúdo inteiro antes de `offset` (o tamanho que `crcs` tem que ter). */
export function entriesDoneAt(plan: ZipPlan, offset: number): number {
  let low = 0;
  let high = plan.entries.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((plan.entries[mid] as ZipEntryPlan).dataEnd <= offset) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** O ponto de retomada serve para este plano? (Um ponto velho de outro zip recomeça do zero.) */
export function checkpointFits(plan: ZipPlan, checkpoint: ZipCheckpoint): boolean {
  const { offset, crcs, partialCrc } = checkpoint;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > plan.totalBytes) return false;
  if (crcs.length !== entriesDoneAt(plan, offset)) return false;
  if (!crcs.every((crc) => Number.isInteger(crc) && crc >= 0 && crc <= MAX32)) return false;
  const current = plan.entries[crcs.length];
  const inData = current !== undefined && offset > current.dataOffset && offset < current.dataEnd;
  return Number.isInteger(partialCrc) && partialCrc >= 0 && partialCrc <= MAX32 && (inData || partialCrc === 0);
}

/** O CRC-32 guardado no banco: 4 bytes por arquivo, em base64 (100 mil arquivos: ~530 KB). */
export function packCrcs(crcs: readonly number[]): string {
  const bytes = new Uint8Array(crcs.length * 4);
  const view = new DataView(bytes.buffer);
  crcs.forEach((crc, i) => view.setUint32(i * 4, crc >>> 0, true));
  return Buffer.from(bytes).toString('base64');
}

export function unpackCrcs(packed: string): number[] {
  const bytes = Buffer.from(packed, 'base64');
  if (bytes.length % 4 !== 0) throw new Error('A packed CRC list has a length that is not a multiple of 4.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  return Array.from({ length: bytes.length / 4 }, (_, i) => view.getUint32(i * 4, true));
}

// ─────────────────────────────── O leitor ───────────────────────────────

/**
 * Os bytes de um arquivo, de `start` até o fim, em pedaços. Tem que dar EXATAMENTE `size - start`
 * bytes; quem lê confere (menos ou mais é `ZipSourceError`).
 */
export type OpenEntry = (entry: ZipEntryPlan, start: number) => AsyncIterable<Uint8Array>;

/**
 * O zip em fluxo, a partir de um ponto de retomada: `fill` enche um pedaço do upload (o de 64 MB) e
 * para nele, com o CRC contado SÓ do que entregou — `checkpoint()` é exato em qualquer byte.
 */
export class ZipReader {
  readonly #plan: ZipPlan;
  readonly #open: OpenEntry;
  #offset: number;
  readonly #crcs: number[];
  #partial: number;
  /** O arquivo e o cabeçalho (ou o registro central) da vez, guardados para não refazer a cada byte. */
  #cursor = 0;
  #centralCursor = 0;
  #header: { readonly kind: 'local' | 'descriptor' | 'central'; readonly index: number; readonly bytes: Uint8Array } | null = null;
  #end: Uint8Array | null = null;
  #source: AsyncIterator<Uint8Array> | null = null;
  #sourceIndex = -1;
  /** A posição, no arquivo da vez, do primeiro byte de `#pending`. */
  #sourcePos = 0;
  #pending: Uint8Array = new Uint8Array(0);

  constructor(plan: ZipPlan, open: OpenEntry, from: ZipCheckpoint = ZIP_START) {
    if (!checkpointFits(plan, from)) throw new ZipPlanError(`The resume point (byte ${from.offset}) does not fit this zip.`);
    this.#plan = plan;
    this.#open = open;
    this.#offset = from.offset;
    this.#crcs = [...from.crcs];
    this.#partial = from.partialCrc;
    while (this.#cursor < plan.entries.length && (plan.entries[this.#cursor] as ZipEntryPlan).end <= this.#offset) this.#cursor += 1;
  }

  get offset(): number {
    return this.#offset;
  }

  get done(): boolean {
    return this.#offset >= this.#plan.totalBytes;
  }

  checkpoint(): ZipCheckpoint {
    return { offset: this.#offset, crcs: [...this.#crcs], partialCrc: this.#partial };
  }

  /** Enche `target` (ou o que sobra do zip). Devolve quantos bytes escreveu: menos só no fim. */
  async fill(target: Uint8Array): Promise<number> {
    let written = 0;
    while (written < target.length && this.#offset < this.#plan.totalBytes) {
      written += await this.#step(target.subarray(written));
    }
    return written;
  }

  /** Para de ler (fecha o arquivo da vez no R2). */
  async close(): Promise<void> {
    await this.#closeSource();
  }

  async #closeSource(): Promise<void> {
    const source = this.#source;
    this.#source = null;
    this.#sourceIndex = -1;
    this.#pending = new Uint8Array(0);
    if (source?.return !== undefined) {
      try {
        await source.return();
      } catch {
        // Fechar um fluxo que já quebrou não tem o que dizer.
      }
    }
  }

  /** Copia o pedaço de um bloco fixo (cabeçalho, descritor, registro central, fim) que cabe. */
  #copy(out: Uint8Array, bytes: Uint8Array, blockStart: number): number {
    const from = this.#offset - blockStart;
    const n = Math.min(out.length, bytes.length - from);
    out.set(bytes.subarray(from, from + n));
    this.#offset += n;
    return n;
  }

  #block(kind: 'local' | 'descriptor' | 'central', index: number, make: () => Uint8Array): Uint8Array {
    if (this.#header?.kind !== kind || this.#header.index !== index) this.#header = { kind, index, bytes: make() };
    return this.#header.bytes;
  }

  /** Um arquivo vazio não tem conteúdo para ler: o CRC dele (0) entra quando o cabeçalho acaba. */
  #settleEmpty(entry: ZipEntryPlan): void {
    if (entry.size === 0 && this.#offset >= entry.dataEnd && this.#crcs.length === entry.index) this.#crcs.push(0);
  }

  async #step(out: Uint8Array): Promise<number> {
    const plan = this.#plan;
    if (this.#offset < plan.centralOffset) {
      while ((plan.entries[this.#cursor] as ZipEntryPlan).end <= this.#offset) this.#cursor += 1;
      const entry = plan.entries[this.#cursor] as ZipEntryPlan;
      if (this.#offset < entry.dataOffset) {
        const n = this.#copy(out, this.#block('local', entry.index, () => localHeader(entry)), entry.localOffset);
        this.#settleEmpty(entry);
        return n;
      }
      if (this.#offset < entry.dataEnd) return this.#data(out, entry);
      const crc = this.#crcs[entry.index];
      if (crc === undefined) throw new Error(`zip: no CRC for "${entry.name}" at its descriptor`);
      return this.#copy(out, this.#block('descriptor', entry.index, () => dataDescriptor(entry, crc)), entry.dataEnd);
    }
    if (this.#offset < plan.endOffset) {
      while (this.#centralCursor < plan.entries.length && (plan.entries[this.#centralCursor] as ZipEntryPlan).centralOffset + (plan.entries[this.#centralCursor] as ZipEntryPlan).centralLength <= this.#offset) this.#centralCursor += 1;
      const entry = plan.entries[this.#centralCursor] as ZipEntryPlan;
      const crc = this.#crcs[entry.index];
      if (crc === undefined) throw new Error(`zip: no CRC for "${entry.name}" in the central directory`);
      return this.#copy(out, this.#block('central', entry.index, () => centralRecord(entry, crc)), entry.centralOffset);
    }
    this.#end ??= endRecords(plan);
    return this.#copy(out, this.#end, plan.endOffset);
  }

  async #data(out: Uint8Array, entry: ZipEntryPlan): Promise<number> {
    const position = this.#offset - entry.dataOffset;
    if (this.#source === null || this.#sourceIndex !== entry.index || this.#sourcePos !== position) {
      await this.#closeSource();
      this.#source = this.#open(entry, position)[Symbol.asyncIterator]();
      this.#sourceIndex = entry.index;
      this.#sourcePos = position;
    }
    while (this.#pending.length === 0) {
      const next = await (this.#source as AsyncIterator<Uint8Array>).next();
      if (next.done === true) throw new ZipSourceError(`${entry.key} ended at byte ${this.#sourcePos} of ${entry.size}.`);
      this.#pending = next.value;
      if (this.#sourcePos + this.#pending.length > entry.size) throw new ZipSourceError(`${entry.key} is bigger than the ${entry.size} bytes on record.`);
    }
    const n = Math.min(out.length, this.#pending.length, entry.dataEnd - this.#offset);
    const piece = this.#pending.subarray(0, n);
    out.set(piece);
    this.#partial = crc32(piece, this.#partial) >>> 0;
    this.#pending = this.#pending.subarray(n);
    this.#sourcePos += n;
    this.#offset += n;
    if (this.#offset === entry.dataEnd) {
      this.#crcs.push(this.#partial);
      this.#partial = 0;
      await this.#closeSource();
    }
    return n;
  }
}
