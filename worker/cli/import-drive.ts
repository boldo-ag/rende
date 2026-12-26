/**
 * MANDAR PARA O RENDE UMA CENA QUE ESTÁ NO DRIVE (14/10/2026) — sem passar pelo navegador de ninguém:
 * o worker baixa o `.zip` (ou o `.c4d`) do Drive com a conta da farm, sobe para o R2 em partes, tira o
 * thumb do `.c4d` e cria o job, como o "New job" do painel faria.
 *
 *   cd /opt/rende && sudo docker compose exec -T worker npx tsx worker/cli/import-drive.ts --owner leo@example.com --file <id do Drive> [--file …]
 *
 * - A conta da farm (`farm@example.com`) tem que enxergar o arquivo (compartilhado com ela, ou com o
 *   link aberto).
 * - O `.c4d` dentro do zip é o que o painel escolheria (`readSceneFile`, o mesmo código do navegador).
 * - O job nasce em RASCUNHO, e a análise começa sozinha (as duas etapas, 14/10/2026): alguém confere
 *   os frames no painel e clica em "Render N frames" (na lista mesmo). Antes ele nascia mandado, com os
 *   frames da cena, e o job #11 saiu com um frame só (a cena estava em "Current Frame") sem ninguém
 *   ver. O nome é o do arquivo, sem a extensão.
 * - O arquivo baixado fica em `/tmp/rende-import/` só até subir.
 *
 * O STDOUT tem uma linha por arquivo: `<número do job> <nome>`. O resto vai para o stderr.
 */

// PRIMEIRO import, de propósito: o `.env` tem que estar carregado antes de `db/client` ser avaliado.
import 'dotenv/config';

import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, open, rm, stat, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';

import { readSceneFile, type NamedBlob } from '@/lib/client/scene-file';
import type { Ctx } from '@/lib/ctx';
import { db } from '@/lib/db/client';
import { loadDriveConfig } from '@/lib/delivery/config';
import { DriveClient } from '@/lib/delivery/drive';
import { createJob } from '@/lib/jobs/commands';
import { sceneKey, thumbKey } from '@/lib/storage/keys';
import type { Storage, UploadedPart } from '@/lib/storage/s3';
import { serverStorage } from '@/lib/storage/server';

/**
 * 16 MB, 3 de cada vez: o mesmo do navegador. O worker tem 1 GB, e com 64 MB × 4 (mais as cópias do
 * `fetch`) o primeiro import morreu sem memória (14/10/2026).
 */
const PART_BYTES = 16 * 1024 * 1024;
const PARALLEL_PARTS = 3;
const TMP = '/tmp/rende-import';

function say(line: string): void {
  process.stderr.write(`${line}\n`);
}

function gb(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

interface Args {
  readonly owner: string;
  readonly files: readonly string[];
}

function parseArgs(argv: readonly string[]): Args {
  let owner = '';
  const files: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--owner') owner = (argv[++i] ?? '').trim().toLowerCase();
    else if (arg === '--file') files.push((argv[++i] ?? '').trim());
    else throw new Error(`Unknown option "${arg}". Use --owner <email> --file <Drive id> [--file …].`);
  }
  if (owner === '' || files.length === 0 || files.some((id) => !/^[\w-]{10,}$/u.test(id))) {
    throw new Error('Usage: import-drive --owner <email> --file <Drive id> [--file …]');
  }
  return { owner, files };
}

/** Baixa o arquivo do Drive para o disco, em fluxo. */
async function download(drive: DriveClient, apiUrl: string, id: string, path: string): Promise<void> {
  const url = `${apiUrl}/drive/v3/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`;
  const response = await fetch(url, { headers: { authorization: `Bearer ${await drive.accessToken()}` } });
  if (!response.ok || response.body === null) throw new Error(`Drive answered ${response.status} downloading ${id}.`);
  await pipeline(Readable.fromWeb(response.body as WebReadableStream<Uint8Array>), createWriteStream(path));
}

/**
 * O arquivo do disco com a cara de um `File` do navegador — só o que `readSceneFile` usa (`name`,
 * `size` e `slice().arrayBuffer()`). O `fs.openAsBlob` do Node não achou o fim de um zip de 8,5 GB
 * (14/10/2026); lendo pela posição, achou.
 */
function fileBlob(handle: FileHandle, name: string, size: number): NamedBlob {
  const slice = (start = 0, end = size): { arrayBuffer(): Promise<ArrayBuffer> } => ({
    arrayBuffer: async () => {
      const length = Math.max(0, Math.min(end, size) - start);
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, start);
      return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + length) as ArrayBuffer;
    },
  });
  return { name, size, slice } as unknown as NamedBlob;
}

/** Sobe o arquivo do disco para o R2 em partes (o mesmo multipart do navegador). */
async function uploadFile(storage: Storage, key: string, path: string, size: number): Promise<void> {
  const { uploadId } = await storage.startMultipart(key, 'application/zip');
  const parts: UploadedPart[] = [];
  const count = Math.ceil(size / PART_BYTES);
  const handle = await open(path, 'r');
  try {
    let next = 1;
    const worker = async (): Promise<void> => {
      for (let part = next++; part <= count; part = next++) {
        const start = (part - 1) * PART_BYTES;
        const length = Math.min(PART_BYTES, size - start);
        const buffer = Buffer.alloc(length);
        await handle.read(buffer, 0, length, start);
        const signed = await storage.signPart(key, uploadId, part, 3600);
        const response = await fetch(signed, { method: 'PUT', body: buffer });
        const etag = response.headers.get('etag');
        if (!response.ok || etag === null) throw new Error(`The bucket answered ${response.status} for part ${part}.`);
        parts.push({ partNumber: part, etag });
        if (part % 40 === 0 || part === count) say(`  uploaded part ${part} of ${count}`);
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL_PARTS, count) }, worker));
    await storage.completeMultipart(key, uploadId, parts);
  } catch (error) {
    await storage.abortMultipart(key, uploadId).catch(() => undefined);
    throw error;
  } finally {
    await handle.close();
  }
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  const config = loadDriveConfig();
  if (!config.on) throw new Error(config.reason);
  const storage = serverStorage();
  if (storage === undefined) throw new Error('The farm storage (S3_*) is not set.');
  const owner = await db.user.findUnique({ where: { email: args.owner }, select: { id: true, email: true, role: true } });
  if (owner === null) throw new Error(`${args.owner} never signed in to Rende.`);
  const drive = new DriveClient(config.settings.account);
  const ctx: Ctx = { db, user: { kind: 'user', id: owner.id, email: owner.email, role: owner.role }, now: new Date(), storage };

  for (const fileId of args.files) {
    const file = await drive.getFile(fileId);
    if (file === null) throw new Error(`The farm Drive account can't see ${fileId}. Share it with that account.`);
    say(`${file.name}: ${gb(file.size ?? 0)}, downloading from Drive`);
    const dir = join(TMP, fileId);
    await mkdir(dir, { recursive: true });
    const path = join(dir, file.name);
    try {
      const started = Date.now();
      await download(drive, config.settings.account.apiUrl, fileId, path);
      const size = (await stat(path)).size;
      if (file.size !== null && size !== file.size) throw new Error(`The download stopped at ${gb(size)} of ${gb(file.size)}.`);
      say(`  downloaded in ${Math.round((Date.now() - started) / 1000)} s`);

      // O `.c4d` e o preview primeiro (lendo o arquivo pela posição); depois o upload.
      const handle = await open(path, 'r');
      let sceneFile: string;
      let preview: Uint8Array | null;
      try {
        const reading = await readSceneFile(fileBlob(handle, file.name, size));
        sceneFile = reading.defaultScene;
        preview = await reading.preview(sceneFile);
      } finally {
        await handle.close();
      }
      const id = randomUUID().replace(/-/gu, '').slice(0, 25);
      const key = sceneKey(id, file.name);
      say(`  scene ${sceneFile}; uploading to the farm storage`);
      const upStarted = Date.now();
      await uploadFile(storage, key, path, size);
      say(`  uploaded in ${Math.round((Date.now() - upStarted) / 1000)} s`);

      let thumb: string | null = null;
      if (preview !== null) {
        thumb = thumbKey(id);
        await storage.put(thumb, preview, 'image/jpeg', preview.length);
      }
      const job = await createJob(
        ctx,
        { name: file.name.replace(/\.(zip|c4d)$/iu, ''), sceneFile, sceneKey: key, sceneBytes: size },
        { id, thumbKey: thumb },
      );
      say(`  job #${job.number}: a draft; the analysis starts now, then render it from the Jobs list`);
      process.stdout.write(`${job.number} ${file.name}\n`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  return 0;
}

main()
  .then((code) => db.$disconnect().finally(() => process.exit(code)))
  .catch((error: unknown) => {
    say(`import-drive: ${error instanceof Error ? error.message : String(error)}`);
    void db.$disconnect().finally(() => process.exit(1));
  });
