/**
 * Um escritor de .zip mínimo, só para os testes: entradas guardadas (0) ou Deflate (8), e o ZIP64
 * forçado (os campos cheios de 0xFFFF… com o extra 0x0001, o registro ZIP64 do fim e o
 * localizador) — o formato de um zip de cena de mais de 4 GB, sem precisar de 4 GB.
 */
import { crc32, deflateRawSync } from 'node:zlib';

export interface ZipInput {
  readonly name: string;
  readonly data: Uint8Array;
  readonly method?: 0 | 8;
}

function u16(value: number): Buffer {
  const out = Buffer.alloc(2);
  out.writeUInt16LE(value);
  return out;
}

function u32(value: number): Buffer {
  const out = Buffer.alloc(4);
  out.writeUInt32LE(value >>> 0);
  return out;
}

function u64(value: number): Buffer {
  const out = Buffer.alloc(8);
  out.writeBigUInt64LE(BigInt(value));
  return out;
}

export function makeZip(entries: readonly ZipInput[], options: { readonly zip64?: boolean; readonly comment?: string } = {}): Uint8Array {
  const zip64 = options.zip64 === true;
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const method = entry.method ?? 8;
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.from(entry.data);
    const body = method === 8 ? deflateRawSync(data) : data;
    const crc = crc32(data);
    const local = Buffer.concat([u32(0x04034b50), u16(20), u16(0x800), u16(method), u16(0), u16(0), u32(crc), u32(body.length), u32(data.length), u16(name.length), u16(0), name, body]);
    const extra = zip64 ? Buffer.concat([u16(0x0001), u16(24), u64(data.length), u64(body.length), u64(offset)]) : Buffer.alloc(0);
    centrals.push(
      Buffer.concat([
        u32(0x02014b50),
        u16(20),
        u16(20),
        u16(0x800),
        u16(method),
        u16(0),
        u16(0),
        u32(crc),
        u32(zip64 ? 0xffffffff : body.length),
        u32(zip64 ? 0xffffffff : data.length),
        u16(name.length),
        u16(extra.length),
        u16(0),
        u16(0),
        u16(0),
        u32(0),
        u32(zip64 ? 0xffffffff : offset),
        name,
        extra,
      ]),
    );
    locals.push(local);
    offset += local.length;
  }
  const directory = Buffer.concat(centrals);
  const comment = Buffer.from(options.comment ?? '', 'utf8');
  const tail: Buffer[] = [];
  if (zip64) {
    const recordAt = offset + directory.length;
    tail.push(Buffer.concat([u32(0x06064b50), u64(44), u16(45), u16(45), u32(0), u32(0), u64(entries.length), u64(entries.length), u64(directory.length), u64(offset)]));
    tail.push(Buffer.concat([u32(0x07064b50), u32(0), u64(recordAt), u32(1)]));
  }
  tail.push(
    Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(zip64 ? 0xffff : entries.length), u16(zip64 ? 0xffff : entries.length), u32(zip64 ? 0xffffffff : directory.length), u32(zip64 ? 0xffffffff : offset), u16(comment.length), comment]),
  );
  return new Uint8Array(Buffer.concat([...locals, directory, ...tail]));
}
