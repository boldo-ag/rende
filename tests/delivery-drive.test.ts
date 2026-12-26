/**
 * O DRIVE E O UPLOAD RETOMÁVEL (0.9.0, `src/lib/delivery/drive.ts` e `upload.ts`) contra o Drive de
 * mentira (`tests/support/fake-drive.ts`, um servidor HTTP de verdade): o token, as pastas com nome
 * escapado, o zip em pedaços de 256 KB, e as falhas no meio — a conexão que cai no meio de um pedaço,
 * 503, o Drive que guarda só metade, a sessão vencida — sem um byte errado no fim. E a retomada de
 * outro processo, a partir do ponto de retomada salvo.
 */
import { createHash, randomBytes } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { DriveClient, DriveError, FOLDER_MIME, redactSession, type DriveAccount } from '@/lib/delivery/drive';
import { driveQueryString } from '@/lib/delivery/naming';
import { uploadZip, type UploadProgress } from '@/lib/delivery/upload';
import { planZip, ZipReader, type OpenEntry, type ZipPlan } from '@/lib/delivery/zip';

import { startFakeDrive, type FakeDrive } from './support/fake-drive';

const UNIT = 256 * 1024;
let drive: FakeDrive;
let account: DriveAccount;

beforeAll(async () => {
  drive = await startFakeDrive();
  account = { clientId: 'fake-client.apps.googleusercontent.com', clientSecret: 'fake-secret', refreshToken: 'fake-refresh-token', apiUrl: drive.url, tokenUrl: `${drive.url}/token` };
});

afterAll(async () => {
  await drive.close();
});

beforeEach(() => {
  Object.assign(drive.control, { dropAfterBytes: null, fail503: 0, partial: 0, expireSessions: false, rejectRefresh: false });
});

const client = (options: { now?: () => number } = {}): DriveClient => new DriveClient(account, { retryDelayMs: () => 1, ...options });

/** Um zip de ~1,6 MB (cinco arquivos), com o conteúdo em memória. */
function sample(): { plan: ZipPlan; open: OpenEntry; data: Map<string, Uint8Array> } {
  const data = new Map<string, Uint8Array>();
  const sources = [300_000, 512_000, 1, 0, 777_777].map((size, i) => {
    const name = i % 2 === 0 ? `shot000${i}.png` : `AOV/shot_AOV000${i}.exr`;
    data.set(name, new Uint8Array(randomBytes(size)));
    return { name, key: `frames/job-1/${name}`, size, modified: new Date('2026-10-13T12:00:00Z') };
  });
  const open: OpenEntry = async function* (entry, start) {
    const bytes = data.get(entry.name) as Uint8Array;
    for (let at = start; at < bytes.length; at += 50_000) yield bytes.subarray(at, Math.min(bytes.length, at + 50_000));
  };
  return { plan: planZip(sources), open, data };
}

async function wholeZip(plan: ZipPlan, open: OpenEntry): Promise<Buffer> {
  const out = new Uint8Array(plan.totalBytes);
  await new ZipReader(plan, open).fill(out);
  return Buffer.from(out);
}

async function folder(api: DriveClient, name: string): Promise<string> {
  return (await api.createFolder(name, drive.rootFolderId)).id;
}

describe('the Drive client', () => {
  it('signs in with the refresh token, and a revoked token is an account error without any secret in it', async () => {
    const api = client();
    const before = drive.stats.tokens;
    await api.accessToken();
    await api.accessToken();
    expect(drive.stats.tokens).toBe(before + 1);
    drive.control.rejectRefresh = true;
    const error = await client().accessToken().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DriveError);
    expect((error as DriveError).kind).toBe('auth');
    expect((error as DriveError).message).toContain('invalid_grant');
    expect((error as DriveError).message).not.toContain('fake-secret');
    expect((error as DriveError).message).not.toContain('fake-refresh-token');
  });

  it('renews the access token before it runs out', async () => {
    let now = Date.now();
    const api = client({ now: () => now });
    await api.accessToken();
    const before = drive.stats.tokens;
    now += 56 * 60_000; // a 4 min do fim (o token vale 1 h; renova com 5 min de folga)
    await api.list(`${driveQueryString(drive.rootFolderId)} in parents`);
    expect(drive.stats.tokens).toBe(before + 1);
  });

  it('finds a folder by an escaped name, and only that one', async () => {
    const api = client();
    const tricky = "O'Brien \\ cut";
    const id = await folder(api, tricky);
    await folder(api, "O'Brien");
    const found = await api.list(`mimeType = '${FOLDER_MIME}' and name = ${driveQueryString(tricky)} and ${driveQueryString(drive.rootFolderId)} in parents and trashed = false`);
    expect(found.map((file) => file.id)).toEqual([id]);
    expect(await api.getFile('nope')).toBeNull();
  });

  it('never prints the upload id of a session', () => {
    expect(redactSession('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=ABC-secret_123')).toBe('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=[redacted]');
  });
});

describe('the resumable upload', () => {
  async function upload(options: { chunk?: number; maxFailures?: number } = {}) {
    const api = client();
    const { plan, open } = sample();
    const parent = await folder(api, `job-${randomBytes(4).toString('hex')}`);
    const session = await api.startUpload({ name: 'job_1_renders.zip', parentId: parent }, plan.totalBytes);
    const commits: UploadProgress[] = [];
    const result = await uploadZip({
      drive: api,
      session,
      reader: new ZipReader(plan, open),
      totalBytes: plan.totalBytes,
      committed: 0,
      chunkBytes: options.chunk ?? UNIT,
      retryDelayMs: () => 1,
      ...(options.maxFailures === undefined ? {} : { maxFailures: options.maxFailures }),
      onCommit: async (progress) => {
        commits.push(progress);
      },
    });
    return { result, commits, expected: await wholeZip(plan, open), plan, parent };
  }

  it('sends the zip in 256 KB pieces, each confirmed, and the file on Drive is the zip, byte for byte', async () => {
    const { result, commits, expected, plan, parent } = await upload();
    expect(commits.length).toBe(Math.ceil(plan.totalBytes / UNIT));
    expect(commits.at(-1)?.committed).toBe(plan.totalBytes);
    expect(commits.reduce((sum, commit) => sum + commit.newBytes, 0)).toBe(plan.totalBytes);
    expect(Buffer.compare(drive.fileBytes(result.file.id), expected)).toBe(0);
    expect(result.md5).toBe(createHash('md5').update(expected).digest('hex'));
    expect(result.file.md5Checksum).toBe(result.md5);
    expect(result.file.parents).toEqual([parent]);
    expect(result.interruptions).toBe(0);
  });

  it('the connection cut in the middle of a piece: asks where it stopped and continues from there', async () => {
    drive.control.dropAfterBytes = UNIT * 2 + 100_000;
    const drops = drive.stats.drops;
    const { result, expected } = await upload({ chunk: UNIT * 4 });
    expect(drive.stats.drops).toBe(drops + 1);
    expect(result.interruptions).toBe(1);
    expect(Buffer.compare(drive.fileBytes(result.file.id), expected)).toBe(0);
  });

  it('503s and a Drive that keeps only half of a piece do not change a byte', async () => {
    drive.control.fail503 = 2;
    drive.control.partial = 2;
    const { result, expected } = await upload({ chunk: UNIT * 2 });
    expect(result.interruptions).toBe(2);
    expect(Buffer.compare(drive.fileBytes(result.file.id), expected)).toBe(0);
  });

  it('gives up after six failures in a row without progress (the next attempt resumes)', async () => {
    drive.control.fail503 = 50;
    const error = await upload({ maxFailures: 6 }).catch((caught: unknown) => caught);
    expect((error as DriveError).kind).toBe('server');
  });

  it('an expired session is "gone": the delivery opens another', async () => {
    const api = client();
    const { plan, open } = sample();
    const parent = await folder(api, 'expiring');
    const session = await api.startUpload({ name: 'x.zip', parentId: parent }, plan.totalBytes);
    drive.control.expireSessions = true;
    const error = await uploadZip({ drive: api, session, reader: new ZipReader(plan, open), totalBytes: plan.totalBytes, committed: 0, chunkBytes: UNIT, retryDelayMs: () => 1, onCommit: async () => undefined }).catch((caught: unknown) => caught);
    expect((error as DriveError).kind).toBe('gone');
  });

  it('another process resumes from the saved checkpoint and Drive ends with the same zip', async () => {
    const api = client();
    const { plan, open } = sample();
    const parent = await folder(api, 'resume-across');
    const session = await api.startUpload({ name: 'job_2_renders.zip', parentId: parent }, plan.totalBytes);
    let saved: UploadProgress | null = null;
    // O primeiro "worker" morre no meio do segundo pedaço: o Drive guardou parte dele (até o múltiplo
    // de 256 KB que chegou), mas o ponto de retomada salvo é o fim do primeiro.
    const first = await uploadZip({
      drive: api,
      session,
      reader: new ZipReader(plan, open),
      totalBytes: plan.totalBytes,
      committed: 0,
      chunkBytes: UNIT * 4,
      maxFailures: 0,
      retryDelayMs: () => 1,
      onCommit: async (progress) => {
        saved = progress;
        drive.control.dropAfterBytes = UNIT * 1.5;
      },
    }).catch((caught: unknown) => caught);
    expect((first as DriveError).kind).toBe('network');
    expect(saved).not.toBeNull();
    const checkpoint = (saved as unknown as UploadProgress).checkpoint;
    expect(checkpoint.offset).toBe(UNIT * 4);

    // O segundo pergunta ao Drive, e continua do ponto de retomada (os bytes entre os dois são pulados).
    const status = await api.queryUpload(session, plan.totalBytes);
    expect(status.kind).toBe('incomplete');
    const committed = status.kind === 'incomplete' ? status.committed : 0;
    expect(committed).toBe(UNIT * 5);
    const second = await uploadZip({ drive: api, session, reader: new ZipReader(plan, open, JSON.parse(JSON.stringify(checkpoint))), totalBytes: plan.totalBytes, committed, chunkBytes: UNIT, retryDelayMs: () => 1, onCommit: async () => undefined });
    expect(second.resumedFrom).toBe(committed);
    expect(second.md5).toBeNull();
    expect(Buffer.compare(drive.fileBytes(second.file.id), await wholeZip(plan, open))).toBe(0);
  });

  it('a new revision of the same file keeps the id (delivering again does not duplicate)', async () => {
    const api = client();
    const { result } = await upload();
    const { plan, open } = sample();
    const session = await api.startUpload({ fileId: result.file.id, name: 'job_1_renders.zip' }, plan.totalBytes);
    const again = await uploadZip({ drive: api, session, reader: new ZipReader(plan, open), totalBytes: plan.totalBytes, committed: 0, chunkBytes: UNIT * 8, retryDelayMs: () => 1, onCommit: async () => undefined });
    expect(again.file.id).toBe(result.file.id);
    expect(drive.files.get(result.file.id)?.revisions).toBe(2);
    expect(Buffer.compare(drive.fileBytes(result.file.id), await wholeZip(plan, open))).toBe(0);
  });
});
