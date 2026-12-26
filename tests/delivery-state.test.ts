/**
 * AS REGRAS DA ENTREGA (0.9.0, `src/lib/delivery/state.ts` e `config.ts`), puras: o que fazer depois
 * de cada falha (tentar de novo com espera crescente; esperar a conta ou a cota sem gastar
 * tentativa; desistir), o pedido que chega no meio, o que a tela mostra, o botão — e a configuração
 * (as três variáveis, os dois formatos de `token.json`, o arquivo que qualquer um lê).
 */
import { describe, expect, it } from 'vitest';

import { chunkBytesFrom, DEFAULT_CHUNK_BYTES, deliveryLanesFrom, loadDriveConfig, type ConfigFiles } from '@/lib/delivery/config';
import { DriveError } from '@/lib/delivery/drive';
import {
  classifyFailure,
  deliverAction,
  deliveryBackoffMs,
  DeliveryError,
  deliveryView,
  DELIVERY_MAX_ATTEMPTS,
  formatBytes,
  planAfterFailure,
  statusAfterSuccess,
  type DeliveryRow,
} from '@/lib/delivery/state';
import { ZipSourceError } from '@/lib/delivery/zip';
import { ago } from '@/lib/jobs/labels';

const NOW = new Date('2026-10-13T18:00:00.000Z');
const later = (ms: number): Date => new Date(NOW.getTime() + ms);

describe('after a failed attempt', () => {
  it('a network or Drive hiccup tries again, waiting 1, 2, 4, 8, 16, 30 min; the 8th gives up', () => {
    expect([1, 2, 3, 4, 5, 6, 7].map(deliveryBackoffMs)).toEqual([60_000, 120_000, 240_000, 480_000, 960_000, 1_800_000, 1_800_000]);
    expect(planAfterFailure('retry', 1, NOW)).toEqual({ status: 'PENDING', nextAttemptAt: later(60_000), attempts: 1, final: false });
    expect(planAfterFailure('retry', DELIVERY_MAX_ATTEMPTS, NOW)).toMatchObject({ status: 'FAILED', final: true });
  });

  it('a broken account waits 10 min and a full day quota 1 h, without spending an attempt; stopping the worker goes back now', () => {
    expect(planAfterFailure('account', 3, NOW)).toEqual({ status: 'PENDING', nextAttemptAt: later(600_000), attempts: 2, final: false });
    expect(planAfterFailure('quota', 1, NOW)).toEqual({ status: 'PENDING', nextAttemptAt: later(3_600_000), attempts: 0, final: false });
    expect(planAfterFailure('stopped', 1, NOW)).toEqual({ status: 'PENDING', nextAttemptAt: NOW, attempts: 0, final: false });
    expect(planAfterFailure('permanent', 1, NOW)).toMatchObject({ status: 'FAILED', final: true });
  });

  it('each error lands in the right class', () => {
    expect(classifyFailure(new DriveError('auth', 'x'))).toBe('account');
    expect(classifyFailure(new DriveError('config', 'x'))).toBe('account');
    expect(classifyFailure(new DriveError('quota', 'x'))).toBe('quota');
    expect(classifyFailure(new DriveError('rate', 'x'))).toBe('retry');
    expect(classifyFailure(new DriveError('network', 'x'))).toBe('retry');
    expect(classifyFailure(new DriveError('stopped', 'x'))).toBe('stopped');
    expect(classifyFailure(new DeliveryError('nothing', { permanent: true }))).toBe('permanent');
    expect(classifyFailure(new ZipSourceError('changed'))).toBe('retry');
    expect(classifyFailure(new Error('db'))).toBe('retry');
  });

  it('asked again during the delivery: it goes again when it ends', () => {
    expect(statusAfterSuccess(later(-1000), NOW)).toBe('DELIVERED');
    expect(statusAfterSuccess(later(1000), NOW)).toBe('PENDING');
  });
});

describe('what the job page shows', () => {
  const base: DeliveryRow = { status: 'PENDING', attempts: 0, requestedAt: later(-5000), nextAttemptAt: later(-5000), lastError: null, sentBytes: BigInt(0), zipBytes: null, driveFolderUrl: null, deliveredAt: null, deliveredBytes: null, deliveredFiles: null };

  it('waiting, uploading, retrying, delivered, failed', () => {
    expect(deliveryView(base, NOW, ago)).toMatchObject({ state: 'pending', label: 'Waiting', tone: 'neutral', active: true });
    expect(deliveryView({ ...base, status: 'DELIVERING', zipBytes: BigInt(2_600_000_000), sentBytes: BigInt(1_300_000_000) }, NOW, ago)).toMatchObject({ state: 'delivering', detail: '1.3 GB of 2.6 GB uploaded.', progress: 0.5 });
    expect(deliveryView({ ...base, attempts: 2, lastError: 'Drive answered 503', nextAttemptAt: later(240_000) }, NOW, ago)).toMatchObject({ label: 'Retrying', tone: 'caution', detail: 'Trying again in 4 min: Drive answered 503' });
    const delivered = deliveryView({ ...base, status: 'DELIVERED', deliveredAt: later(-300_000), deliveredBytes: BigInt(3_500_000), deliveredFiles: 36, driveFolderUrl: 'https://drive.google.com/drive/folders/X' }, NOW, ago);
    expect(delivered).toMatchObject({ state: 'delivered', label: 'Delivered', tone: 'positive', detail: '36 files · 3.5 MB · 5 min ago', folderUrl: 'https://drive.google.com/drive/folders/X', active: false });
    expect(deliveryView({ ...base, status: 'FAILED', lastError: 'No rendered frames are stored for this job.' }, NOW, ago)).toMatchObject({ state: 'failed', tone: 'destructive' });
  });

  it('formats sizes in Drive units', () => {
    expect(formatBytes(999)).toBe('999 bytes');
    expect(formatBytes(3_500_000)).toBe('3.5 MB');
    expect(formatBytes(750_000_000_000)).toBe('750 GB');
  });

  it('the deliver button: owner or admin, a settled job with stored frames, nothing running', () => {
    const job = { manage: true, jobStatus: 'DONE' as const, storedFiles: 36, delivery: null };
    expect(deliverAction(job)).toBe('Deliver to Drive');
    expect(deliverAction({ ...job, delivery: { status: 'DELIVERED', deliveredAt: NOW } })).toBe('Deliver again');
    expect(deliverAction({ ...job, delivery: { status: 'FAILED', deliveredAt: null } })).toBe('Deliver again');
    expect(deliverAction({ ...job, jobStatus: 'FAILED' })).toBe('Deliver saved frames');
    expect(deliverAction({ ...job, jobStatus: 'CANCELED' })).toBe('Deliver saved frames');
    expect(deliverAction({ ...job, jobStatus: 'RENDERING' })).toBeNull();
    expect(deliverAction({ ...job, manage: false })).toBeNull();
    expect(deliverAction({ ...job, storedFiles: 0 })).toBeNull();
    expect(deliverAction({ ...job, delivery: { status: 'DELIVERING', deliveredAt: null } })).toBeNull();
  });
});

describe('the Drive configuration', () => {
  const credentials = JSON.stringify({ installed: { client_id: 'id.apps.googleusercontent.com', client_secret: 'secret', token_uri: 'https://oauth2.googleapis.com/token' } });
  const pythonToken = JSON.stringify({ token: 'ya29.old', refresh_token: '1//refresh', client_id: 'id.apps.googleusercontent.com', client_secret: 'secret', scopes: ['https://www.googleapis.com/auth/drive'], expiry: '2026-10-12T00:00:00Z' });
  const nodeToken = JSON.stringify({ access_token: 'ya29.old', refresh_token: '1//refresh-node', scope: 'https://www.googleapis.com/auth/drive', token_type: 'Bearer', expiry_date: 1 });
  const files = (contents: Record<string, string>, modes: Record<string, number> = {}): ConfigFiles => ({
    readText: (path) => {
      const text = contents[path];
      if (text === undefined) throw Object.assign(new Error('nope'), { code: 'ENOENT' });
      return text;
    },
    mode: (path) => modes[path] ?? 0o100640,
  });
  const env = { DRIVE_CREDENTIALS_FILE: '/run/secrets/drive/credentials.json', DRIVE_TOKEN_FILE: '/run/secrets/drive/token.json', DRIVE_ROOT_FOLDER_ID: '1aBcD_eFGhIjKLm2NoPQ3RsTUvWxYzAbC' };

  it('is off, saying what is missing, without the three variables', () => {
    expect(loadDriveConfig({}, files({}))).toEqual({ on: false, reason: 'DRIVE_CREDENTIALS_FILE, DRIVE_TOKEN_FILE, DRIVE_ROOT_FOLDER_ID not set' });
    expect(loadDriveConfig({ ...env, DRIVE_TOKEN_FILE: '' }, files({}))).toMatchObject({ on: false, reason: 'DRIVE_TOKEN_FILE not set' });
  });

  it('reads the installed-app credentials and the Python token.json of the old farm', () => {
    const config = loadDriveConfig(env, files({ [env.DRIVE_CREDENTIALS_FILE]: credentials, [env.DRIVE_TOKEN_FILE]: pythonToken }));
    expect(config).toEqual({
      on: true,
      settings: {
        account: { clientId: 'id.apps.googleusercontent.com', clientSecret: 'secret', refreshToken: '1//refresh', apiUrl: 'https://www.googleapis.com', tokenUrl: 'https://oauth2.googleapis.com/token' },
        rootFolderId: '1aBcD_eFGhIjKLm2NoPQ3RsTUvWxYzAbC',
        chunkBytes: DEFAULT_CHUNK_BYTES,
      },
    });
  });

  it('reads the Node token.json too, and points at the fake Drive only on this machine', () => {
    const contents = { [env.DRIVE_CREDENTIALS_FILE]: credentials, [env.DRIVE_TOKEN_FILE]: nodeToken };
    const local = loadDriveConfig({ ...env, DRIVE_API_URL: 'http://127.0.0.1:9200' }, files(contents));
    expect(local.on && local.settings.account).toMatchObject({ refreshToken: '1//refresh-node', apiUrl: 'http://127.0.0.1:9200', tokenUrl: 'http://127.0.0.1:9200/token' });
    expect(loadDriveConfig({ ...env, DRIVE_API_URL: 'http://evil.example' }, files(contents))).toMatchObject({ on: false });
  });

  it('refuses a token file anyone on the machine can read, an unreadable one, and one without refresh_token', () => {
    const contents = { [env.DRIVE_CREDENTIALS_FILE]: credentials, [env.DRIVE_TOKEN_FILE]: pythonToken };
    const open = loadDriveConfig(env, files(contents, { [env.DRIVE_TOKEN_FILE]: 0o100644 }));
    expect(open).toMatchObject({ on: false });
    expect(!open.on && open.reason).toContain('can be read by anyone');
    expect(loadDriveConfig(env, files({ [env.DRIVE_CREDENTIALS_FILE]: credentials }))).toMatchObject({ on: false, reason: `cannot read DRIVE_TOKEN_FILE (${env.DRIVE_TOKEN_FILE}): ENOENT` });
    expect(loadDriveConfig(env, files({ ...contents, [env.DRIVE_TOKEN_FILE]: '{"token":"x"}' }))).toMatchObject({ on: false });
    expect(loadDriveConfig({ ...env, DRIVE_ROOT_FOLDER_ID: "x' or '1" }, files(contents))).toMatchObject({ on: false });
  });

  it('the chunk is 64 MB by default and a multiple of 256 KB', () => {
    expect(chunkBytesFrom(undefined)).toBe(64 * 1024 * 1024);
    expect(chunkBytesFrom('8')).toBe(8 * 1024 * 1024);
    expect(chunkBytesFrom('0.25')).toBe(256 * 1024);
    expect(typeof chunkBytesFrom('0.3')).toBe('string');
    expect(typeof chunkBytesFrom('0')).toBe('string');
  });

  it('three deliveries at once by default, from 1 to 8 (20/11/2026)', () => {
    expect(deliveryLanesFrom(undefined)).toEqual({ lanes: 3, warning: null });
    expect(deliveryLanesFrom('1')).toEqual({ lanes: 1, warning: null });
    expect(deliveryLanesFrom('8')).toEqual({ lanes: 8, warning: null });
    for (const bad of ['0', '9', '2.5', 'many']) {
      const got = deliveryLanesFrom(bad);
      expect(got.lanes).toBe(3);
      expect(got.warning).toContain('DRIVE_PARALLEL');
    }
  });
});
