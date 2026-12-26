/**
 * Um bucket de mentira, em memória, com a porta `Storage` de `src/lib/storage/s3.ts` (o desenho do
 * outro app nosso: a regra recebe o bucket pelo `Ctx`, e o teste passa este). Os "links assinados" são textos
 * `fake://` que dizem o que assinam — o teste confere a chave, o tipo, o tamanho e o prazo.
 */
import { MissingObjectError, type ObjectInfo, type ReadOptions, type SignGetOptions, type SignPutOptions, type Storage, type UploadedPart } from '@/lib/storage/s3';

export interface FakeStorage extends Storage {
  readonly objects: Map<string, ObjectInfo>;
  /** O conteúdo de verdade (a entrega no Drive lê daqui); objeto sem conteúdo lê zeros. */
  readonly contents: Map<string, Uint8Array>;
  /** Quantas leituras cada chave teve (e de que byte). */
  readonly reads: Array<{ readonly key: string; readonly start: number }>;
  /** Guarda um objeto com o conteúdo. */
  putBytes(key: string, data: Uint8Array): void;
  /** A próxima leitura desta chave quebra depois de `afterBytes` (a rede caindo no meio). */
  breakNextRead(key: string, afterBytes: number): void;
  /** Os multipart abertos: a chave e as partes que o teste "subiu". */
  readonly multiparts: Map<string, { key: string; contentType: string; parts: Map<number, number> }>;
  readonly signed: string[];
  /** Simula o navegador subindo uma parte (o tamanho dela). */
  uploadPart(uploadId: string, partNumber: number, bytes: number): void;
  /** Simula um PUT pelo link (o thumb, um frame). */
  putObject(key: string, bytes: number, contentType?: string): void;
}

export function fakeStorage(): FakeStorage {
  const objects = new Map<string, ObjectInfo>();
  const multiparts = new Map<string, { key: string; contentType: string; parts: Map<number, number> }>();
  const signed: string[] = [];
  const contents = new Map<string, Uint8Array>();
  const reads: Array<{ key: string; start: number }> = [];
  const breaks = new Map<string, number>();
  let next = 0;
  const sign = (url: string): string => {
    signed.push(url);
    return url;
  };
  return {
    bucket: 'rende-test',
    objects,
    multiparts,
    signed,
    contents,
    reads,
    putBytes(key, data) {
      contents.set(key, data);
      objects.set(key, { sizeBytes: data.length, contentType: 'application/octet-stream' });
    },
    breakNextRead(key, afterBytes) {
      breaks.set(key, afterBytes);
    },
    async read(key: string, options: ReadOptions = {}) {
      const info = objects.get(key);
      if (info === undefined) throw new MissingObjectError(key);
      const start = options.start ?? 0;
      reads.push({ key, start });
      const data = contents.get(key) ?? new Uint8Array(info.sizeBytes);
      const breakAfter = breaks.get(key);
      breaks.delete(key);
      async function* body(): AsyncGenerator<Uint8Array> {
        const step = 64 * 1024;
        let sent = 0;
        for (let at = start; at < data.length; at += step) {
          const piece = data.subarray(at, Math.min(data.length, at + step));
          if (breakAfter !== undefined && sent + piece.length > breakAfter) {
            if (breakAfter > sent) yield piece.subarray(0, breakAfter - sent);
            throw new Error('socket hang up (fake)');
          }
          sent += piece.length;
          yield piece;
        }
      }
      return { body: body(), totalBytes: data.length };
    },
    uploadPart(uploadId, partNumber, bytes) {
      const upload = multiparts.get(uploadId);
      if (upload === undefined) throw new Error(`no multipart ${uploadId}`);
      upload.parts.set(partNumber, bytes);
    },
    putObject(key, bytes, contentType = 'application/octet-stream') {
      objects.set(key, { sizeBytes: bytes, contentType });
    },
    async startMultipart(key: string, contentType: string) {
      next += 1;
      const uploadId = `mp-${next}`;
      multiparts.set(uploadId, { key, contentType, parts: new Map() });
      return { uploadId };
    },
    async signPart(key: string, uploadId: string, partNumber: number, expiresIn: number) {
      return sign(`fake://part/${key}?upload=${uploadId}&part=${partNumber}&expires=${expiresIn}`);
    },
    async completeMultipart(key: string, uploadId: string, parts: readonly UploadedPart[]) {
      const upload = multiparts.get(uploadId);
      if (upload === undefined || upload.key !== key) throw new Error('NoSuchUpload');
      const size = parts.reduce((sum, part) => sum + (upload.parts.get(part.partNumber) ?? 0), 0);
      objects.set(key, { sizeBytes: size, contentType: upload.contentType });
      multiparts.delete(uploadId);
    },
    async abortMultipart(_key: string, uploadId: string) {
      multiparts.delete(uploadId);
    },
    async signPut(key: string, options: SignPutOptions) {
      return sign(`fake://put/${key}?type=${options.contentType}&bytes=${options.contentLength}&expires=${options.expiresIn}`);
    },
    async signGet(key: string, options: SignGetOptions) {
      return sign(`fake://get/${key}?expires=${options.expiresIn}`);
    },
    async head(key: string) {
      return objects.get(key) ?? null;
    },
    async put(key: string, body: unknown, contentType: string, contentLength: number) {
      objects.set(key, { sizeBytes: contentLength, contentType });
      // Os bytes de verdade, quando vieram inteiros (a miniatura de um frame); o fluxo do backup não fica.
      if (body instanceof Uint8Array) contents.set(key, body);
    },
    async remove(key: string) {
      objects.delete(key);
    },
  };
}
