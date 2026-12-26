/**
 * `zip-jobs` (19/10/2026) — UM zip com os frames de vários jobs da mesma cena, no Drive. Nasceu de uma cena pesada
 * que saiu em três jobs (o primeiro, o "Render again" dos frames que faltaram e o resto).
 *
 *   docker compose … exec -T worker npx tsx worker/cli/zip-jobs.ts --jobs 25,26,34 [--name "SC03 completo"]
 *
 * O zip é montado do R2 enquanto sobe (o mesmo escritor e o mesmo upload retomável da entrega no Drive, sem
 * arquivo na VPS), em `Renders/<dono do primeiro job>/<nome>/<nome>_renders.zip`. O nome padrão é o do primeiro
 * job com os números (`SC07_Processador_SH020_WIDE_25+26+34`). Um arquivo com o mesmo caminho em dois jobs
 * entra uma vez: o mais novo (o "Render again" vence o de antes). O progresso sai no stderr; no stdout, só o
 * endereço da pasta.
 */

// PRIMEIRO import, de propósito: o `.env` tem que estar carregado antes de `db/client` ser avaliado.
import 'dotenv/config';

import { db } from '@/lib/db/client';
import { loadDriveConfig } from '@/lib/delivery/config';
import { openFromStorage } from '@/lib/delivery/deliver';
import { DriveClient, FOLDER_MIME, type DriveFile } from '@/lib/delivery/drive';
import { driveFolderUrl, driveQueryString, safeJobName, userFolderName } from '@/lib/delivery/naming';
import { uploadZip } from '@/lib/delivery/upload';
import { planZip, ZIP_START, ZipReader, type ZipSource } from '@/lib/delivery/zip';
import { serverStorage } from '@/lib/storage/server';
import { formatBytes } from '@/lib/uploads/progress';

const USAGE = `Usage: zip-jobs --jobs 25,26,34 [--name NAME]

Puts the stored frames of several jobs in ONE zip on Drive, in the folder of the owner of the first job.`;

function say(line: string): void {
  process.stderr.write(`${line}\n`);
}

function parseArgs(argv: readonly string[]): { readonly jobs: number[]; readonly name: string | null } | null {
  const got = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i] ?? '';
    const value = argv[i + 1];
    if (!['--jobs', '--name'].includes(flag) || value === undefined) return null;
    got.set(flag, value.trim());
  }
  const jobs = (got.get('--jobs') ?? '')
    .split(',')
    .map((part) => Number(part.trim()))
    .filter((n) => Number.isSafeInteger(n) && n > 0);
  return jobs.length === 0 ? null : { jobs: [...new Set(jobs)], name: got.get('--name') ?? null };
}

async function folderIn(drive: DriveClient, name: string, parentId: string): Promise<DriveFile> {
  const found = await drive.list(`mimeType = '${FOLDER_MIME}' and name = ${driveQueryString(name)} and ${driveQueryString(parentId)} in parents and trashed = false`);
  return found[0] ?? drive.createFolder(name, parentId);
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  if (args === null) {
    say(USAGE);
    return 64;
  }
  const config = loadDriveConfig();
  if (!config.on) {
    say(`zip-jobs: Drive is off: ${config.reason}`);
    return 1;
  }
  const storage = serverStorage();
  if (storage === undefined) {
    say('zip-jobs: the R2 bucket (S3_*) is not set.');
    return 1;
  }
  const jobs = await db.job.findMany({
    where: { number: { in: args.jobs } },
    select: { number: true, name: true, owner: { select: { email: true } }, outputs: { where: { key: { not: null } }, select: { name: true, key: true, bytes: true, createdAt: true } } },
  });
  const missing = args.jobs.filter((n) => !jobs.some((job) => job.number === n));
  if (missing.length > 0) {
    say(`zip-jobs: no job ${missing.map((n) => `#${n}`).join(', ')}.`);
    return 1;
  }
  const first = jobs.find((job) => job.number === args.jobs[0]) ?? jobs[0];
  if (first === undefined) return 1;

  // Um caminho, um arquivo: o mais novo vence.
  const byName = new Map<string, ZipSource & { readonly job: number }>();
  for (const job of jobs) {
    for (const output of job.outputs) {
      const name = output.name.replace(/\\/gu, '/');
      const known = byName.get(name);
      if (known === undefined || known.modified < output.createdAt) byName.set(name, { name, key: output.key as string, size: Number(output.bytes), modified: output.createdAt, job: job.number });
    }
  }
  const sources = [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  if (sources.length === 0) {
    say('zip-jobs: no stored frames in these jobs.');
    return 1;
  }
  const plan = planZip(sources);
  const base = safeJobName(args.name ?? `${first.name}_${args.jobs.join('+')}`);
  const zipName = `${base}_renders.zip`;
  for (const job of jobs) say(`zip-jobs: #${job.number} gives ${sources.filter((source) => source.job === job.number).length} files`);
  say(`zip-jobs: ${plan.entries.length} files, ${formatBytes(plan.totalBytes)} → Renders/${userFolderName(first.owner.email)}/${base}/${zipName}`);

  const drive = new DriveClient(config.settings.account);
  const root = await drive.getFile(config.settings.rootFolderId);
  if (root === null || root.mimeType !== FOLDER_MIME || root.trashed) {
    say('zip-jobs: DRIVE_ROOT_FOLDER_ID is not a folder the farm account can see.');
    return 1;
  }
  const userFolder = await folderIn(drive, userFolderName(first.owner.email), root.id);
  const folder = await folderIn(drive, base, userFolder.id);
  const session = await drive.startUpload({ name: zipName, parentId: folder.id }, plan.totalBytes);
  const reader = new ZipReader(plan, openFromStorage(storage, undefined), ZIP_START);
  const started = Date.now();
  let shown = 0;
  try {
    const result = await uploadZip({
      drive,
      session,
      reader,
      totalBytes: plan.totalBytes,
      committed: 0,
      chunkBytes: config.settings.chunkBytes,
      log: (msg, extra) => say(`zip-jobs: ${msg} ${JSON.stringify(extra)}`),
      onCommit: (progress) => {
        const percent = Math.floor((progress.committed / plan.totalBytes) * 100);
        if (percent >= shown + 5) {
          shown = percent - (percent % 5);
          say(`zip-jobs: ${shown}% (${formatBytes(progress.committed)}) after ${Math.round((Date.now() - started) / 1000)} s`);
        }
        return Promise.resolve();
      },
    });
    const check = await drive.getFile(result.file.id);
    if (check === null || check.size !== plan.totalBytes) {
      say(`zip-jobs: Drive has ${check?.size ?? 'no'} bytes; ${plan.totalBytes} were sent.`);
      return 1;
    }
    say(`zip-jobs: done in ${Math.round((Date.now() - started) / 1000)} s: ${zipName} (${formatBytes(plan.totalBytes)}, ${plan.entries.length} files)`);
    process.stdout.write(`${driveFolderUrl(folder.id)}\n`);
    return 0;
  } finally {
    await reader.close();
  }
}

main()
  .then((code) => db.$disconnect().finally(() => process.exit(code)))
  .catch((error: unknown) => {
    say(`zip-jobs: ${error instanceof Error ? error.message : String(error)}`);
    void db.$disconnect().finally(() => process.exit(1));
  });
