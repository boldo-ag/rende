/**
 * UMA ENTREGA, do começo ao fim — o que o worker roda, até 3 ao mesmo tempo (`worker/delivery.ts`):
 *
 *   1. pega a próxima entrega (`claimDelivery`), com um aluguel de 2 min renovado a cada 30 s;
 *   2. lê as saídas do job (`OutputFile` com chave no R2) e calcula o zip (`planZip`): a lista, o
 *      tamanho exato e o `manifestHash` (nome, chave, tamanho e data de cada arquivo);
 *   3. acha (ou cria) `Renders/<pessoa>/<job>_<número>/` no Drive, com as buscas escapadas;
 *   4. a sessão: se a tentativa anterior deixou uma, do MESMO zip, pergunta ao Drive até onde chegou
 *      e continua do ponto de retomada; senão abre uma — de uma revisão nova do zip que já está na
 *      pasta (o mesmo arquivo, o mesmo link: entregar de novo não duplica), ou de um arquivo novo;
 *   5. sobe em pedaços (`uploadZip`), lendo o R2 em fluxo (`ZipReader`), e guarda o ponto de retomada
 *      a cada pedaço;
 *   6. confere: o arquivo existe, está fora da lixeira, na pasta do job, com o tamanho mandado (e o
 *      MD5, quando o zip passou inteiro por esta tentativa) — o que a versão de 12/10 da farm antiga
 *      passou a conferir antes de limpar qualquer coisa;
 *   7. assenta: DELIVERED (com o id do arquivo, a pasta, o link e o tamanho) e o evento na linha do
 *      tempo; ou a falha, com a próxima tentativa (`state.ts`).
 *
 * Nada de arquivo temporário: a memória é o pedaço do upload (64 MB) e o que o R2 tem em voo.
 *
 * AS PASTAS, UMA ENTREGA DE CADA VEZ (20/11/2026): com várias entregas juntas, duas da mesma pessoa
 * (ou dos takes que dividem a pasta) procurariam a pasta ao mesmo tempo, não achariam, e cada uma
 * criaria a sua: duas pastas com o mesmo nome. O passo das pastas passa pela fila `folderTurn`.
 */

import { createHash } from 'node:crypto';

import type { Ctx } from '@/lib/ctx';
import type { Db } from '@/lib/db/types';
import { MissingObjectError, type Storage } from '@/lib/storage/s3';

import { DriveError, FOLDER_MIME, redactSession, type DriveClient, type DriveFile } from './drive';
import { deliveryPath, driveFolderUrl, driveQueryString, jobFolderName, PERSONAL_FOLDER, userFolderName, zipFileName } from './naming';
import { classifyFailure, DELIVERY_LEASE_RENEW_MS, DeliveryError, DRIVE_DAILY_LIMIT_BYTES, formatBytes, type FailureClass, type FailurePlan } from './state';
import { claimDelivery, failDelivery, finishDelivery, renewDeliveryLease, saveDeliveryProgress, saveDeliverySession, type ClaimedDelivery, type DeliveredZip } from './store';
import { uploadZip } from './upload';
import { checkpointFits, planZip, ZIP_START, ZipReader, type OpenEntry, type ZipCheckpoint, type ZipPlan, type ZipSource } from './zip';

export type DeliveryLog = (level: 'info' | 'warn' | 'error', msg: string, extra?: Record<string, unknown>) => void;

export interface DeliveryDeps {
  readonly db: Db;
  readonly storage: Storage;
  readonly drive: DriveClient;
  readonly rootFolderId: string;
  readonly chunkBytes: number;
  readonly workerId: string;
  readonly log: DeliveryLog;
  /** O worker saindo (SIGTERM): a tentativa para e volta para a fila sem gastar tentativa. */
  readonly signal?: AbortSignal;
  readonly now?: () => Date;
  /** Os tempos de espera (o teste encurta). */
  readonly leaseRenewMs?: number;
  readonly retryDelayMs?: (failures: number) => number;
}

export type DeliveryOutcome =
  | { readonly kind: 'idle' }
  | { readonly kind: 'delivered'; readonly jobNumber: number; readonly zip: DeliveredZip; readonly seconds: number; readonly resumedFrom: number; readonly interruptions: number; readonly status: 'DELIVERED' | 'PENDING' | null }
  | { readonly kind: 'failed'; readonly jobNumber: number | null; readonly error: string; readonly failure: FailureClass; readonly plan: FailurePlan | null };

function systemCtx(deps: DeliveryDeps): Ctx {
  return { db: deps.db, user: { kind: 'system', reason: 'worker.delivery' }, now: (deps.now ?? (() => new Date()))() };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function wait(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(new DriveError('stopped', 'Stopped.'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new DriveError('stopped', 'Stopped.'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

// ─────────────────────────────── O R2 ───────────────────────────────

/** Quantas vezes um arquivo do R2 é reaberto quando a leitura cai no meio. */
const SOURCE_TRIES = 5;

/**
 * Os bytes de um arquivo do R2, de `start` até o fim. A leitura que cai no meio é reaberta do byte em
 * que parou (`Range`), até 5 vezes. O objeto com outro tamanho (renderizado de novo no meio da
 * entrega) é `ZipSourceError` (pelo leitor) — a próxima tentativa refaz o zip com a lista nova.
 */
export function openFromStorage(storage: Storage, signal: AbortSignal | undefined, retryDelayMs: (n: number) => number = (n) => 1000 * n): OpenEntry {
  return async function* open(entry, start) {
    let position = start;
    let failures = 0;
    while (position < entry.size) {
      try {
        const read = await storage.read(entry.key, { start: position, ...(signal === undefined ? {} : { signal }) });
        if (read.totalBytes !== entry.size) {
          throw new DeliveryError(`${entry.key} has ${read.totalBytes} bytes in R2, but ${entry.size} on record (it changed during the delivery).`, { permanent: false });
        }
        for await (const chunk of read.body) {
          position += chunk.length;
          failures = 0;
          yield chunk;
        }
        if (position < entry.size) throw new Error(`${entry.key} ended at byte ${position}`);
      } catch (error) {
        if (error instanceof MissingObjectError) {
          throw new DeliveryError(`${error.key} is no longer in R2 (files there are deleted after 30 days), so the zip cannot be made.`, { permanent: true });
        }
        if (error instanceof DeliveryError || signal?.aborted === true) throw error;
        failures += 1;
        if (failures >= SOURCE_TRIES) throw new DeliveryError(`Could not read ${entry.key} from R2: ${messageOf(error)}`, { permanent: false });
        await wait(retryDelayMs(failures), signal);
      }
    }
  };
}

// ─────────────────────────────── O Drive ───────────────────────────────

/** A vez de procurar e criar pastas no Drive: um processo, uma entrega por vez neste passo. */
let folderQueue: Promise<unknown> = Promise.resolve();
function folderTurn<T>(work: () => Promise<T>): Promise<T> {
  const turn = folderQueue.then(work, work);
  folderQueue = turn.catch(() => undefined);
  return turn;
}

/** Acha a pasta pelo nome dentro da mãe, ou cria. Depois de um erro ao criar, procura de novo antes. */
async function findOrCreateFolder(deps: DeliveryDeps, name: string, parentId: string): Promise<DriveFile> {
  for (let attempt = 1; ; attempt += 1) {
    const found = await deps.drive.list(`mimeType = '${FOLDER_MIME}' and name = ${driveQueryString(name)} and ${driveQueryString(parentId)} in parents and trashed = false`);
    if (found[0] !== undefined) {
      if (found.length > 1) deps.log('warn', 'two Drive folders with the same name; using the oldest', { name, folders: found.length });
      return found[0];
    }
    try {
      return await deps.drive.createFolder(name, parentId);
    } catch (error) {
      // A pasta pode ter nascido mesmo com o erro (a resposta se perdeu): a próxima volta a acha.
      const transient = error instanceof DriveError && (error.kind === 'network' || error.kind === 'server' || error.kind === 'rate');
      if (!transient || attempt >= 3) throw error;
      await wait(2000 * attempt, deps.signal);
    }
  }
}

/** O zip que já está na pasta do job (o mesmo arquivo recebe a revisão nova), ou `null`. */
async function existingZip(deps: DeliveryDeps, name: string, folderId: string, previousId: string | null): Promise<DriveFile | null> {
  const found = await deps.drive.list(`name = ${driveQueryString(name)} and ${driveQueryString(folderId)} in parents and trashed = false and mimeType != '${FOLDER_MIME}'`);
  if (found.length > 1) deps.log('warn', 'more than one zip with the same name in the job folder; replacing one, keeping the others', { name, zips: found.length });
  return found.find((file) => file.id === previousId) ?? found[0] ?? null;
}

// ─────────────────────────────── O zip do job ───────────────────────────────

interface JobFiles {
  readonly number: number;
  readonly name: string;
  readonly ownerEmail: string;
  /** Job pessoal de um locador (marco 7): vai para `Renders/<pessoa>/Pessoal/`. */
  readonly personal: boolean;
  /** A pasta dos takes mandados juntos (22/10/2026), ou `null`: a do próprio job. */
  readonly folder: string | null;
  readonly sources: readonly ZipSource[];
}

async function readJobFiles(db: Db, jobId: string): Promise<JobFiles> {
  const job = await db.job.findUniqueOrThrow({
    where: { id: jobId },
    select: { number: true, name: true, billing: true, deliveryFolder: true, owner: { select: { email: true } }, outputs: { where: { key: { not: null } }, select: { name: true, key: true, bytes: true, createdAt: true } } },
  });
  // A ordem é a dos caminhos, byte a byte (nunca a do idioma): o mesmo zip, toda vez.
  const sources = job.outputs
    .map((output) => ({ name: output.name.replace(/\\/gu, '/'), key: output.key as string, size: Number(output.bytes), modified: output.createdAt }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { number: job.number, name: job.name, ownerEmail: job.owner.email, personal: job.billing === 'PERSONAL', folder: job.deliveryFolder, sources };
}

/** O SHA-256 da lista do zip: o mesmo valor, o mesmo zip (e a retomada vale). */
export function manifestHash(sources: readonly ZipSource[]): string {
  const hash = createHash('sha256');
  for (const source of sources) hash.update(`${source.name}\n${source.key}\n${source.size}\n${source.modified.toISOString()}\n`);
  return hash.digest('hex');
}

interface Resume {
  readonly session: string;
  readonly checkpoint: ZipCheckpoint;
  readonly committed: number;
  readonly targetFileId: string | null;
}

/**
 * A sessão da tentativa anterior serve? Mesmo zip (lista e tamanho), ponto de retomada que cabe, e o
 * Drive diz até onde chegou (ou que o arquivo já está pronto). Senão, `null`: abre-se outra.
 */
async function resumeSession(deps: DeliveryDeps, claimed: ClaimedDelivery, plan: ZipPlan, hash: string): Promise<Resume | { readonly done: DriveFile } | null> {
  if (claimed.sessionUrl === null) return null;
  const same = claimed.manifestHash === hash && claimed.zipBytes === plan.totalBytes && claimed.checkpoint !== null && checkpointFits(plan, claimed.checkpoint);
  if (!same || claimed.checkpoint === null) {
    deps.log('info', 'the job files changed since the last attempt; the zip starts over', { delivery: claimed.id });
    return null;
  }
  try {
    const status = await deps.drive.queryUpload(claimed.sessionUrl, plan.totalBytes);
    if (status.kind === 'complete') return { done: status.file };
    if (status.committed < claimed.checkpoint.offset) {
      deps.log('warn', 'Drive has less than the saved resume point; the zip starts over', { committed: status.committed, checkpoint: claimed.checkpoint.offset });
      return null;
    }
    return { session: claimed.sessionUrl, checkpoint: claimed.checkpoint, committed: status.committed, targetFileId: claimed.targetFileId };
  } catch (error) {
    if (error instanceof DriveError && error.kind === 'gone') {
      deps.log('info', 'the Drive upload session expired; the zip starts over', { session: redactSession(claimed.sessionUrl) });
      return null;
    }
    throw error;
  }
}

interface AttemptResult {
  readonly zip: DeliveredZip;
  readonly jobNumber: number;
  readonly resumedFrom: number;
  readonly interruptions: number;
  readonly path: string;
}

async function runAttempt(deps: DeliveryDeps, claimed: ClaimedDelivery, signal: AbortSignal, setJob: (number: number) => void): Promise<AttemptResult> {
  const now = deps.now ?? (() => new Date());
  const job = await readJobFiles(deps.db, claimed.jobId);
  setJob(job.number);
  if (job.sources.length === 0) throw new DeliveryError('No rendered frames are stored for this job, so there is nothing to deliver.', { permanent: true });
  const plan = planZip(job.sources);
  if (plan.totalBytes > DRIVE_DAILY_LIMIT_BYTES) {
    throw new DeliveryError(`The zip would be ${formatBytes(plan.totalBytes)}; Google Drive takes at most 750 GB a day per account, so it cannot go in one file.`, { permanent: true });
  }
  const hash = manifestHash(job.sources);
  const userName = userFolderName(job.ownerEmail);
  // Os takes mandados juntos (22/10/2026) dividem a pasta: cada um com o zip dele, lado a lado.
  const folderName = job.folder ?? jobFolderName(job.name, job.number);
  const zipName = zipFileName(job.name, job.number);
  const path = deliveryPath(job.ownerEmail, job.name, job.number, job.personal, job.folder);

  // A pasta "Renders": se a conta não a vê, é a configuração (não adianta repetir já).
  const root = await deps.drive.getFile(deps.rootFolderId);
  if (root === null || root.mimeType !== FOLDER_MIME || root.trashed) {
    throw new DriveError('config', 'DRIVE_ROOT_FOLDER_ID is not a folder the farm account can see (or it is in the trash).');
  }
  const jobFolder = await folderTurn(async () => {
    const userFolder = await findOrCreateFolder(deps, userName, root.id);
    const parentFolder = job.personal ? await findOrCreateFolder(deps, PERSONAL_FOLDER, userFolder.id) : userFolder;
    return findOrCreateFolder(deps, folderName, parentFolder.id);
  });

  for (let round = 1; ; round += 1) {
    const resumed = round === 1 ? await resumeSession(deps, claimed, plan, hash) : null;
    let session: string;
    let checkpoint: ZipCheckpoint;
    let committed: number;
    let file: DriveFile | null = null;
    let md5: string | null = null;
    let resumedFrom = 0;
    let interruptions = 0;

    if (resumed !== null && 'done' in resumed) {
      file = resumed.done;
      resumedFrom = plan.totalBytes;
    } else {
      if (resumed !== null) {
        ({ session, checkpoint, committed } = resumed);
        deps.log('info', 'resuming a Drive upload', { job: job.number, at: committed, of: plan.totalBytes });
      } else {
        const existing = await existingZip(deps, zipName, jobFolder.id, claimed.driveFileId);
        session = await deps.drive.startUpload(existing === null ? { name: zipName, parentId: jobFolder.id } : { fileId: existing.id, name: zipName }, plan.totalBytes);
        checkpoint = ZIP_START;
        committed = 0;
        const saved = await saveDeliverySession(deps.db, claimed.id, deps.workerId, now(), {
          sessionUrl: session,
          targetFileId: existing?.id ?? null,
          manifestHash: hash,
          zipBytes: plan.totalBytes,
          fileCount: plan.entries.length,
          driveFolderId: jobFolder.id,
          checkpoint,
          sentBytes: 0,
        });
        if (!saved) throw new DriveError('stopped', 'This delivery was taken over by another worker.');
        deps.log('info', existing === null ? 'uploading a new zip to Drive' : 'uploading a new revision of the zip to Drive', { job: job.number, path, bytes: plan.totalBytes, files: plan.entries.length });
      }
      const reader = new ZipReader(plan, openFromStorage(deps.storage, signal, deps.retryDelayMs), checkpoint);
      try {
        const result = await uploadZip({
          drive: deps.drive,
          session,
          reader,
          totalBytes: plan.totalBytes,
          committed,
          chunkBytes: deps.chunkBytes,
          signal,
          ...(deps.retryDelayMs === undefined ? {} : { retryDelayMs: deps.retryDelayMs }),
          log: (msg, extra) => deps.log('warn', msg, { job: job.number, ...extra }),
          onCommit: async (progress) => {
            const ok = await saveDeliveryProgress(deps.db, claimed.id, deps.workerId, now(), { sentBytes: progress.committed, checkpoint: progress.checkpoint, newBytes: progress.newBytes });
            if (!ok) throw new DriveError('stopped', 'This delivery was taken over by another worker.');
          },
        });
        file = result.file;
        md5 = result.md5;
        resumedFrom = result.resumedFrom;
        interruptions = result.interruptions;
      } catch (error) {
        // A sessão venceu (ou o Drive perdeu o que tinha): uma volta com sessão nova, do zero.
        if (error instanceof DriveError && error.kind === 'gone' && round < 2) {
          deps.log('warn', 'the Drive upload session is gone; starting the zip over with a new one', { job: job.number });
          continue;
        }
        throw error;
      } finally {
        await reader.close();
      }
    }

    if (file === null) throw new Error('delivery: the upload ended without a file');
    // A conferência: o arquivo existe, fora da lixeira, na pasta do job, com o tamanho mandado.
    const check = await deps.drive.getFile(file.id);
    if (check === null) throw new DeliveryError(`The zip is not in Drive after the upload (${path}).`, { permanent: false });
    if (check.trashed) throw new DeliveryError(`The zip went to the Drive trash (${path}).`, { permanent: false });
    if (check.size !== plan.totalBytes) throw new DeliveryError(`Drive has ${check.size ?? 'no'} bytes for ${path}; ${plan.totalBytes} were sent.`, { permanent: false });
    if (!check.parents.includes(jobFolder.id)) throw new DeliveryError(`The zip is not in the job folder on Drive (${path}).`, { permanent: false });
    if (md5 !== null && check.md5Checksum !== null && check.md5Checksum !== md5) throw new DeliveryError(`The zip on Drive does not match what was sent (MD5) for ${path}.`, { permanent: false });
    return {
      zip: { fileId: check.id, folderId: jobFolder.id, folderUrl: driveFolderUrl(jobFolder.id), zipName, bytes: plan.totalBytes, files: plan.entries.length },
      jobNumber: job.number,
      resumedFrom,
      interruptions,
      path,
    };
  }
}

/** Pega a próxima entrega e a leva até o fim (ou até a falha). `idle`: nada na fila. */
export async function deliverNext(deps: DeliveryDeps): Promise<DeliveryOutcome> {
  const now = deps.now ?? (() => new Date());
  const claimed = await claimDelivery(deps.db, deps.workerId, now());
  if (claimed === null) return { kind: 'idle' };

  const started = Date.now();
  const attempt = new AbortController();
  const signal = deps.signal === undefined ? attempt.signal : AbortSignal.any([deps.signal, attempt.signal]);
  let leaseLost = false;
  let jobNumber: number | null = null;
  const renew = setInterval(() => {
    renewDeliveryLease(deps.db, claimed.id, deps.workerId, now())
      .then((ok) => {
        if (!ok) {
          leaseLost = true;
          attempt.abort();
        }
      })
      .catch((error: unknown) => deps.log('warn', 'could not renew the delivery lease', { error: messageOf(error) }));
  }, deps.leaseRenewMs ?? DELIVERY_LEASE_RENEW_MS);

  try {
    const result = await runAttempt(deps, claimed, signal, (number) => {
      jobNumber = number;
    });
    clearInterval(renew);
    const message = `Delivered to Drive: ${result.zip.zipName} (${result.zip.files} ${result.zip.files === 1 ? 'file' : 'files'}, ${formatBytes(result.zip.bytes)}).`;
    const status = await finishDelivery(systemCtx(deps), claimed, deps.workerId, result.zip, message);
    return { kind: 'delivered', jobNumber: result.jobNumber, zip: result.zip, seconds: (Date.now() - started) / 1000, resumedFrom: result.resumedFrom, interruptions: result.interruptions, status };
  } catch (error) {
    clearInterval(renew);
    const failure: FailureClass = deps.signal?.aborted === true ? 'stopped' : classifyFailure(error);
    const said = failure === 'stopped' ? 'The worker stopped during the delivery.' : messageOf(error);
    if (leaseLost) {
      deps.log('warn', 'the delivery was taken over by another worker', { delivery: claimed.id });
      return { kind: 'failed', jobNumber, error: said, failure, plan: null };
    }
    const plan = await failDelivery(systemCtx(deps), claimed, deps.workerId, failure, said);
    return { kind: 'failed', jobNumber, error: said, failure, plan };
  }
}
