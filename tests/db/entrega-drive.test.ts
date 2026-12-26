/**
 * A ENTREGA NO DRIVE (0.9.0) no banco de verdade (`npm run test:db`), com o bucket de mentira (bytes
 * de verdade) e o Drive de mentira (um servidor HTTP): o pedido automático no DONE, o pedido da pessoa
 * (quem pode, de que status), a entrega inteira (a pasta, o zip byte a byte, a conferência, o evento,
 * a tela), entregar de novo sem duplicar, as tentativas com espera, a conta quebrada que não gasta
 * tentativa, o arquivo que sumiu do R2, o worker que para no meio e o próximo que RETOMA do ponto
 * salvo, os arquivos que mudaram entre duas tentativas, o pedido que chega no meio, e o aluguel do
 * worker que morreu.
 */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { claim, complete, fail } from '@/lib/agent/api';
import { deliverNext, type DeliveryDeps } from '@/lib/delivery/deliver';
import { DriveClient, type DriveAccount } from '@/lib/delivery/drive';
import { requestDelivery } from '@/lib/delivery/request';
import { claimDelivery, finishDelivery } from '@/lib/delivery/store';
import { ConflictError, ForbiddenError } from '@/lib/errors';
import { runJobAction } from '@/lib/jobs/commands';
import { getJobDetail, listJobs } from '@/lib/jobs/read';

import { extractZip, readZipEntries } from '../../agent/unzip';
import { startFakeDrive, type FakeDrive } from '../support/fake-drive';
import { fakeStorage, type FakeStorage } from '../support/fake-storage';
import { at, machineCtx, makeJob, makeMachine, makeUser, openDb, resetDb, skipProbes, systemCtx, userCtx, type UserActor } from './support';

const UNIT = 256 * 1024;
const db = openDb();
let drive: FakeDrive;
let account: DriveAccount;
let storage: FakeStorage;
let admin: UserActor;
let artist: UserActor;
const scratch = mkdtempSync(join(tmpdir(), 'rende-entrega-'));

beforeAll(async () => {
  drive = await startFakeDrive();
  account = { clientId: 'fake-client.apps.googleusercontent.com', clientSecret: 'fake-secret', refreshToken: 'fake-refresh-token', apiUrl: drive.url, tokenUrl: `${drive.url}/token` };
});

afterAll(async () => {
  await drive.close();
  await db.$disconnect();
  rmSync(scratch, { recursive: true, force: true });
});

beforeEach(async () => {
  await resetDb(db);
  Object.assign(drive.control, { dropAfterBytes: null, fail503: 0, partial: 0, expireSessions: false, rejectRefresh: false });
  storage = fakeStorage();
  admin = await makeUser(db, 'admin@example.com', 'ADMIN');
  artist = await makeUser(db, 'leo.artist@example.com', 'ARTIST');
});

function deps(over: Partial<DeliveryDeps> & { now?: () => Date } = {}): DeliveryDeps {
  return { db, storage, drive: new DriveClient(account, { retryDelayMs: () => 1 }), rootFolderId: drive.rootFolderId, chunkBytes: UNIT, workerId: 'worker-a', log: () => undefined, retryDelayMs: () => 1, now: () => at(100), ...over };
}

/** Os arquivos de um job: dois frames (a imagem e o AOV), de ~300 KB cada. */
function frameFiles(jobNumber: number, frames: number[], size = 300_000) {
  return frames.flatMap((f) => {
    const pad = String(f).padStart(4, '0');
    return [
      { name: `shot${pad}.png`, bytes: size + f, frame: f, key: `frames/job-${jobNumber}/shot${pad}.png` },
      { name: `AOV/shot_AOV_Diffuse${pad}.exr`, bytes: size * 2 + f, frame: f, key: `frames/job-${jobNumber}/AOV/shot_AOV_Diffuse${pad}.exr` },
    ];
  });
}

/** Um job que renderizou (os arquivos no "R2", com bytes de verdade) e assentou: DONE, ou FAILED. */
async function renderedJob(owner: UserActor, options: { name?: string; failSecond?: boolean } = {}): Promise<{ id: string; number: number }> {
  const job = await makeJob(userCtx(db, owner), { name: options.name ?? 'Test', frames: '1-4', chunkSize: 2, submit: true });
  await skipProbes(db);
  const machine = await makeMachine(db, `TORRE-${job.number}`);
  for (const [index, frames] of [[1, 2], [3, 4]].entries()) {
    const task = (await claim(machineCtx(db, machine, at(1 + index * 10)), {})).task;
    if (task === null) throw new Error('no task');
    if (options.failSecond === true && index === 1) {
      for (let n = 0; n < 3; n += 1) {
        const again = n === 0 ? task : (await claim(machineCtx(db, machine, at(12 + n)), {})).task;
        if (again === null) throw new Error('no retry');
        await fail(machineCtx(db, machine, at(12 + n)), again.id, { error: 'Rendering failed' });
      }
      continue;
    }
    const files = frameFiles(job.number, frames);
    for (const file of files) storage.putBytes(file.key, new Uint8Array(randomBytes(file.bytes)));
    await complete(machineCtx(db, machine, at(2 + index * 10)), task.id, { framesDone: 2, renderSeconds: 1, files });
  }
  return job;
}

const deliveryOf = (jobId: string) => db.delivery.findUniqueOrThrow({ where: { jobId } });

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

/** O zip que está no Drive, extraído, igual byte a byte aos objetos do "R2". */
async function expectZipMatches(fileId: string, jobId: string): Promise<number> {
  const path = join(scratch, `${fileId}.zip`);
  writeFileSync(path, drive.fileBytes(fileId));
  const outputs = await db.outputFile.findMany({ where: { jobId, key: { not: null } }, orderBy: { name: 'asc' } });
  const entries = await readZipEntries(path);
  expect(entries.map((entry) => entry.name).sort()).toEqual(outputs.map((output) => output.name).sort());
  const out = join(scratch, fileId);
  await extractZip(path, out);
  for (const output of outputs) {
    expect(Buffer.compare(readFileSync(join(out, output.name)), storage.contents.get(output.key as string) as Uint8Array)).toBe(0);
  }
  return outputs.length;
}

describe('asking for a delivery', () => {
  it('a job that becomes DONE with stored frames asks by itself (no person, no event of its own)', async () => {
    const job = await renderedJob(artist);
    expect((await db.job.findUniqueOrThrow({ where: { id: job.id } })).status).toBe('DONE');
    const delivery = await deliveryOf(job.id);
    expect(delivery).toMatchObject({ status: 'PENDING', manual: false, requestedById: null, attempts: 0 });
    expect(delivery.nextAttemptAt).toEqual(at(12));
    expect(await db.jobEvent.count({ where: { jobId: job.id, kind: 'delivery.requested' } })).toBe(0);
  });

  it('a DONE job without frames in R2 (the agent without a bucket) asks for nothing', async () => {
    const job = await makeJob(userCtx(db, artist), { frames: '1-2', chunkSize: 2, submit: true });
    await skipProbes(db);
    const machine = await makeMachine(db, 'TORRE-X');
    const task = (await claim(machineCtx(db, machine, at(1)), {})).task;
    await complete(machineCtx(db, machine, at(2)), task?.id, { framesDone: 2, renderSeconds: 1, files: [{ name: 'a0001.png', bytes: 10, frame: 1 }] });
    expect(await db.delivery.count()).toBe(0);
    expect(await rejection(requestDelivery(userCtx(db, artist, at(5)), { number: job.number }))).toMatchObject({ reason: 'NOTHING_TO_DELIVER' });
  });

  it('a FAILED job delivers its saved frames only when someone asks; owner or admin, never someone else', async () => {
    const job = await renderedJob(artist, { failSecond: true });
    expect((await db.job.findUniqueOrThrow({ where: { id: job.id } })).status).toBe('FAILED');
    expect(await db.delivery.count()).toBe(0);
    const other = await makeUser(db, 'other@example.com', 'ARTIST');
    expect(await rejection(requestDelivery(userCtx(db, other, at(20)), { number: job.number }))).toBeInstanceOf(ForbiddenError);
    expect(await requestDelivery(userCtx(db, artist, at(20)), { number: job.number })).toEqual({ number: job.number, result: 'queued' });
    expect(await deliveryOf(job.id)).toMatchObject({ status: 'PENDING', manual: true, requestedById: artist.id });
    const event = await db.jobEvent.findFirstOrThrow({ where: { jobId: job.id, kind: 'delivery.requested' } });
    expect(event).toMatchObject({ message: 'Asked to deliver the 4 saved files to Drive.', actorUserId: artist.id });
    expect(await requestDelivery(userCtx(db, admin, at(21)), { number: job.number })).toMatchObject({ result: 'renewed' });
  });

  it('a job still rendering cannot be delivered (it goes by itself when done)', async () => {
    const job = await makeJob(userCtx(db, artist), { frames: '1-4', chunkSize: 2, submit: true });
    const error = await rejection(requestDelivery(userCtx(db, artist, at(5)), { number: job.number }));
    expect(error).toBeInstanceOf(ConflictError);
    expect(error).toMatchObject({ reason: 'JOB_NOT_FINISHED' });
  });
});

describe('the worker delivering', () => {
  it('zips the outputs into Renders/<person>/<job>_<n>/, checks it, stores the result, and the page shows "Open in Drive"', async () => {
    const job = await renderedJob(artist, { name: "Client's cut" });
    const outcome = await deliverNext(deps());
    expect(outcome.kind).toBe('delivered');
    if (outcome.kind !== 'delivered') return;
    expect(outcome.status).toBe('DELIVERED');

    const user = drive.children(drive.rootFolderId).find((file) => file.name === 'leo.artist');
    const folder = drive.children(user?.id ?? '').find((file) => file.name === `Client's cut_${job.number}`);
    const zips = drive.children(folder?.id ?? '');
    expect(zips.map((file) => file.name)).toEqual([`Client's cut_${job.number}_renders.zip`]);
    const zip = zips[0];
    if (zip === undefined) throw new Error('no zip');
    expect(await expectZipMatches(zip.id, job.id)).toBe(8);

    const delivery = await deliveryOf(job.id);
    expect(delivery).toMatchObject({ status: 'DELIVERED', driveFileId: zip.id, driveFolderId: folder?.id, driveFolderUrl: `https://drive.google.com/drive/folders/${folder?.id}`, deliveredFiles: 8, lockedBy: null, sessionUrl: null, attempts: 0 });
    expect(Number(delivery.deliveredBytes)).toBe(zip.size);
    expect(delivery.checkpoint).toBeNull();
    const event = await db.jobEvent.findFirstOrThrow({ where: { jobId: job.id, kind: 'delivery.done' } });
    expect(event.message).toMatch(/^Delivered to Drive: Client's cut_1_renders\.zip \(8 files, .+ MB\)\.$/u);
    expect(Number((await db.driveUploadDay.findFirstOrThrow()).bytes)).toBe(zip.size);

    const page = await getJobDetail(userCtx(db, artist, at(200)), { number: job.number });
    expect(page?.delivery).toMatchObject({ state: 'delivered', label: 'Delivered', folderUrl: delivery.driveFolderUrl });
    expect(page?.actions.deliver).toBe('Deliver again');
    const stranger = await getJobDetail(userCtx(db, admin, at(200)), { number: job.number });
    expect(stranger?.delivery?.folderUrl).toBe(delivery.driveFolderUrl);
    const list = await listJobs(userCtx(db, artist, at(200)));
    // 21/10/2026: o "Drive" da lista abre a mesma pasta, para o dono e para quem não é; "Only mine" sabe de quem é.
    expect(list.rows.find((row) => row.number === job.number)).toMatchObject({ delivered: true, driveUrl: delivery.driveFolderUrl, mine: true });
    const others = await listJobs(userCtx(db, admin, at(200)));
    expect(others.rows.find((row) => row.number === job.number)).toMatchObject({ driveUrl: delivery.driveFolderUrl, mine: false });
    expect(await deliverNext(deps())).toEqual({ kind: 'idle' });
  });

  it('two deliveries of the same person at once (DRIVE_PARALLEL, 20/11/2026): each takes its own, and the person folder is made once', async () => {
    // Alguém sem pasta no Drive ainda (o Drive de mentira dura o arquivo de teste inteiro).
    const newcomer = await makeUser(db, 'new.artist@example.com', 'ARTIST');
    const first = await renderedJob(newcomer, { name: 'Shot A' });
    const second = await renderedJob(newcomer, { name: 'Shot B' });
    const [a, b] = await Promise.all([deliverNext(deps({ workerId: 'worker-a' })), deliverNext(deps({ workerId: 'worker-a' }))]);
    expect([a.kind, b.kind]).toEqual(['delivered', 'delivered']);
    const numbers = [a, b].map((outcome) => (outcome.kind === 'delivered' ? outcome.jobNumber : null)).sort();
    expect(numbers).toEqual([first.number, second.number].sort());
    const people = drive.children(drive.rootFolderId).filter((file) => file.name === 'new.artist');
    expect(people).toHaveLength(1);
    expect(drive.children(people[0]?.id ?? '').map((file) => file.name).sort()).toEqual([`Shot A_${first.number}`, `Shot B_${second.number}`]);
  });

  it('delivering again replaces the zip with a new revision of the SAME file: no second folder, no second zip', async () => {
    const job = await renderedJob(artist);
    const first = await deliverNext(deps());
    if (first.kind !== 'delivered') throw new Error('not delivered');
    const before = drive.files.size;
    await requestDelivery(userCtx(db, artist, at(150)), { number: job.number });
    const second = await deliverNext(deps({ now: () => at(160) }));
    if (second.kind !== 'delivered') throw new Error(`not delivered again: ${JSON.stringify(second)}`);
    expect(second.zip.fileId).toBe(first.zip.fileId);
    expect(second.zip.folderId).toBe(first.zip.folderId);
    expect(drive.files.size).toBe(before);
    expect(drive.files.get(first.zip.fileId)?.revisions).toBe(2);
    expect(await expectZipMatches(first.zip.fileId, job.id)).toBe(8);
  });

  it('a Drive that keeps failing: the attempt gives up with the resume point saved, and the next one (after 1 min) continues', async () => {
    const job = await renderedJob(artist);
    const sessions = drive.stats.sessions;
    // A primeira tentativa: depois do primeiro pedaço, o Drive cai de vez (mais falhas que o limite).
    let puts = 0;
    const failing = deps({
      drive: new DriveClient(account, {
        retryDelayMs: () => 1,
        fetch: async (url, init) => {
          if (init?.method === 'PUT' && (init.headers as Record<string, string>)['content-range']?.startsWith('bytes ') === true && !(init.headers as Record<string, string>)['content-range']?.startsWith('bytes */')) {
            puts += 1;
            if (puts >= 2) drive.control.fail503 = 100;
          }
          return fetch(url, init);
        },
      }),
    });
    const outcome = await deliverNext(failing);
    expect(outcome).toMatchObject({ kind: 'failed', failure: 'retry' });
    const waiting = await deliveryOf(job.id);
    expect(waiting).toMatchObject({ status: 'PENDING', attempts: 1, lockedBy: null });
    expect(waiting.nextAttemptAt).toEqual(new Date(at(100).getTime() + 60_000));
    expect(waiting.lastError).toContain('503');
    expect(Number(waiting.sentBytes)).toBe(UNIT);
    expect(waiting.sessionUrl).not.toBeNull();
    expect(await db.jobEvent.count({ where: { jobId: job.id, kind: 'delivery.failed' } })).toBe(0);

    // Antes da hora, nada; na hora, retoma a MESMA sessão do byte que o Drive confirmou.
    drive.control.fail503 = 0;
    expect(await deliverNext(deps({ now: () => at(130) }))).toEqual({ kind: 'idle' });
    const resumed = await deliverNext(deps({ now: () => at(161) }));
    if (resumed.kind !== 'delivered') throw new Error(`not delivered: ${JSON.stringify(resumed)}`);
    expect(resumed.resumedFrom).toBe(UNIT);
    expect(drive.stats.sessions).toBe(sessions + 1);
    expect(await expectZipMatches(resumed.zip.fileId, job.id)).toBe(8);
  });

  it('the worker stopping in the middle (deploy) does not spend an attempt, and the next one resumes from the checkpoint', async () => {
    const job = await renderedJob(artist);
    const stop = new AbortController();
    let puts = 0;
    const stopping = deps({
      signal: stop.signal,
      drive: new DriveClient(account, {
        signal: stop.signal,
        retryDelayMs: () => 1,
        fetch: async (url, init) => {
          if (init?.method === 'PUT') puts += 1;
          // O terceiro pedaço: uma parte chega ao Drive, a conexão cai e o worker recebe o SIGTERM.
          if (init?.method !== 'PUT' || puts !== 3) return fetch(url, init);
          drive.control.dropAfterBytes = UNIT * 1.5;
          const sent = fetch(url, init);
          sent.catch(() => stop.abort());
          return sent;
        },
      }),
      chunkBytes: UNIT * 2,
    });
    const outcome = await deliverNext(stopping);
    expect(outcome).toMatchObject({ kind: 'failed', failure: 'stopped' });
    const parked = await deliveryOf(job.id);
    expect(parked).toMatchObject({ status: 'PENDING', attempts: 0, lockedBy: null });
    expect(Number(parked.sentBytes)).toBe(UNIT * 4);
    expect(parked.nextAttemptAt).toEqual(at(100));

    const sessions = drive.stats.sessions;
    const resumed = await deliverNext(deps({ now: () => at(101) }));
    if (resumed.kind !== 'delivered') throw new Error(`not delivered: ${JSON.stringify(resumed)}`);
    // O Drive guardou um pedaço a mais que o ponto salvo: o zip é refeito de 4 até 5 (o CRC) e sobe de 5.
    expect(resumed.resumedFrom).toBe(UNIT * 5);
    expect(drive.stats.sessions).toBe(sessions);
    expect(await expectZipMatches(resumed.zip.fileId, job.id)).toBe(8);
  });

  it('the files changed between two attempts (rendered again): the zip starts over in a new session', async () => {
    const job = await renderedJob(artist);
    const stop = new AbortController();
    let puts = 0;
    await deliverNext(
      deps({
        signal: stop.signal,
        drive: new DriveClient(account, {
          signal: stop.signal,
          retryDelayMs: () => 1,
          fetch: async (url, init) => {
            if (init?.method === 'PUT' && (puts += 1) === 2) stop.abort();
            return fetch(url, init);
          },
        }),
      }),
    );
    const output = await db.outputFile.findFirstOrThrow({ where: { jobId: job.id, name: 'shot0001.png' } });
    const fresh = new Uint8Array(randomBytes(123_456));
    storage.putBytes(output.key as string, fresh);
    await db.outputFile.update({ where: { id: output.id }, data: { bytes: BigInt(fresh.length), createdAt: at(50) } });
    const sessions = drive.stats.sessions;
    const outcome = await deliverNext(deps({ now: () => at(101) }));
    if (outcome.kind !== 'delivered') throw new Error(`not delivered: ${JSON.stringify(outcome)}`);
    expect(outcome.resumedFrom).toBe(0);
    expect(drive.stats.sessions).toBe(sessions + 1);
    expect(await expectZipMatches(outcome.zip.fileId, job.id)).toBe(8);
  });

  it('a revoked Drive token waits 10 min without spending an attempt', async () => {
    const job = await renderedJob(artist);
    drive.control.rejectRefresh = true;
    const outcome = await deliverNext(deps());
    expect(outcome).toMatchObject({ kind: 'failed', failure: 'account' });
    const waiting = await deliveryOf(job.id);
    expect(waiting).toMatchObject({ status: 'PENDING', attempts: 0 });
    expect(waiting.nextAttemptAt).toEqual(new Date(at(100).getTime() + 600_000));
    expect(waiting.lastError).toContain('invalid_grant');
    expect(waiting.lastError).not.toContain('fake-refresh-token');
  });

  it('a frame that is no longer in R2 fails the delivery for good, on the timeline', async () => {
    const job = await renderedJob(artist);
    const output = await db.outputFile.findFirstOrThrow({ where: { jobId: job.id, name: 'shot0003.png' } });
    await storage.remove(output.key as string);
    const outcome = await deliverNext(deps());
    expect(outcome).toMatchObject({ kind: 'failed', failure: 'permanent' });
    const failed = await deliveryOf(job.id);
    expect(failed).toMatchObject({ status: 'FAILED', sessionUrl: null });
    expect(failed.lastError).toContain('no longer in R2');
    const event = await db.jobEvent.findFirstOrThrow({ where: { jobId: job.id, kind: 'delivery.failed' } });
    expect(event.message).toContain("Couldn't deliver to Drive");
    const page = await getJobDetail(userCtx(db, artist, at(200)), { number: job.number });
    expect(page?.delivery).toMatchObject({ state: 'failed', label: 'Delivery failed' });
    expect(page?.actions.deliver).toBe('Deliver again');
  });

  it('asked again during the delivery: it ends PENDING, and goes again', async () => {
    const job = await renderedJob(artist);
    const claimed = await claimDelivery(db, 'worker-a', at(100));
    if (claimed === null) throw new Error('nothing claimed');
    expect(await requestDelivery(userCtx(db, artist, at(110)), { number: job.number })).toMatchObject({ result: 'again-after-current' });
    const status = await finishDelivery(systemCtx(db, at(120)), claimed, 'worker-a', { fileId: 'F', folderId: 'D', folderUrl: 'https://drive.google.com/drive/folders/D', zipName: 'z.zip', bytes: 10, files: 1 }, 'Delivered.');
    expect(status).toBe('PENDING');
    expect(await deliveryOf(job.id)).toMatchObject({ status: 'PENDING', driveFileId: 'F', attempts: 0 });
  });

  it('a worker that died mid-delivery: after the 2-min lease another takes it over; a job rendering again waits', async () => {
    const job = await renderedJob(artist);
    expect(await claimDelivery(db, 'worker-dead', at(100))).not.toBeNull();
    expect(await claimDelivery(db, 'worker-b', at(150))).toBeNull();
    const taken = await claimDelivery(db, 'worker-b', at(221));
    expect(taken).toMatchObject({ jobId: job.id, attempts: 2 });
    // O job que voltou a renderizar ("Retry failed" de um FAILED) não entrega até assentar de novo.
    const failedJob = await renderedJob(artist, { name: 'Other', failSecond: true });
    await requestDelivery(userCtx(db, artist, at(300)), { number: failedJob.number });
    await runJobAction(userCtx(db, artist, at(301)), { number: failedJob.number, action: 'retry' });
    // (A do primeiro job ainda é do worker-b: o aluguel dele vai até 341 s.)
    expect(await claimDelivery(db, 'worker-c', at(330))).toBeNull();
  });
});
