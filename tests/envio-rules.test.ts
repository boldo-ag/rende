/**
 * AS REGRAS PURAS DO MARCO 4: as chaves do R2 (nada sai do prefixo do job), as partes do upload, as
 * texturas que bloqueiam (com o JSON de verdade do probe v3 nas duas cenas de teste), o formulário
 * do rascunho, as palavras do upload e as contas do backup.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { BACKUP_EVERY_MS, BACKUP_RETRY_MS, dumpProblem, MIN_DUMP_BYTES, nextBackupAt, pgEnvironment } from '@/lib/backup/backup';
import { newId } from '@/lib/ids';
import { jobStatusView, renderLabelOf, renderWarningOf, type AnalysisJob } from '@/lib/jobs/analysis';
import {
  currentFrameWarning,
  frameCountLabel,
  framesError,
  framesPlan,
  framesWithCount,
  rangePlan,
  rangeText,
  sendBlockReason,
  simpleRange,
  takesPlan,
  WAIT_FOR_ANALYSIS,
  wholeNumber,
  type DraftForm,
  type DraftState,
} from '@/lib/jobs/draft-rules';
import { blockingMessage, blockingTextures, missingTextureNote, missingTextures, summarizeProbe } from '@/lib/jobs/probe';
import { backupKey, frameKey, isBrowserImage, isSafeId, MAX_PARTS, MIN_PART_BYTES, outputContentType, planParts, safeFileName, sceneKey, thumbKey } from '@/lib/storage/keys';
import { stableSigningDate } from '@/lib/storage/s3';
import { formatBytes, uploadProgressLabel } from '@/lib/uploads/progress';
import { retryable, retryDelayMs } from '@/lib/uploads/retry';

const PROBE_OK: unknown = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'probe-v3-teste.json'), 'utf8'));
const PROBE_BLOCKED: unknown = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'probe-v3-bloqueio.json'), 'utf8'));

describe('the bucket keys', () => {
  it('puts each thing under its prefix, with a safe file name', () => {
    const id = newId(new Date('2026-10-13T12:00:00Z'));
    expect(isSafeId(id)).toBe(true);
    expect(sceneKey(id, 'CENA 04 Ação.zip')).toBe(`cenas/${id}/CENA_04_Acao.zip`);
    expect(sceneKey(id, '../../etc/passwd.zip')).toBe(`cenas/${id}/passwd.zip`);
    expect(thumbKey(id)).toBe(`thumbs/${id}.jpg`);
    expect(() => sceneKey('../x', 'a.zip')).toThrow('is not a job id');
    expect(safeFileName('???.c4d')).toBe('scene.c4d');
    expect(backupKey(new Date('2026-10-13T14:00:07.123Z'))).toBe('backups/rende-2026-10-13T140007Z.dump');
  });

  it('keeps every output inside frames/job-<number>/', () => {
    expect(frameKey(12, 'rende-teste0001.png')).toBe('frames/job-12/rende-teste0001.png');
    expect(frameKey(12, 'AOV\\rende-teste_AOV_diffuse filter_1_0001.exr')).toBe('frames/job-12/AOV/rende-teste_AOV_diffuse filter_1_0001.exr');
    for (const bad of ['../job-13/x.png', '/x.png', 'C:/x.png', 'a/../../x', 'x\u0001.png', `${'a'.repeat(1100)}.png`]) expect(frameKey(12, bad)).toBeNull();
    expect(() => frameKey(0, 'x.png')).toThrow();
  });

  it('types the outputs and knows which ones the browser shows', () => {
    expect(outputContentType('a/b0001.EXR')).toBe('image/x-exr');
    expect(outputContentType('b0001.png')).toBe('image/png');
    expect(outputContentType('notes')).toBe('application/octet-stream');
    expect(isBrowserImage('b0001.png')).toBe(true);
    expect(isBrowserImage('b0001.exr')).toBe(false);
  });

  it('cuts the upload in 16 MiB parts, growing them for a giant scene', () => {
    expect(planParts(100)).toEqual({ partBytes: 16 * 1024 * 1024, parts: 1 });
    expect(planParts(40 * 1024 * 1024)).toEqual({ partBytes: 16 * 1024 * 1024, parts: 3 });
    const giant = planParts(500 * 1024 ** 3);
    expect(giant.parts).toBeLessThanOrEqual(MAX_PARTS);
    expect(giant.partBytes).toBeGreaterThanOrEqual(MIN_PART_BYTES);
  });

  it('signs with a rounded clock, so the same image keeps the same link for a while', () => {
    expect(stableSigningDate(Date.parse('2026-10-13T12:04:59Z'), 300).toISOString()).toBe('2026-10-13T12:00:00.000Z');
    expect(stableSigningDate(Date.parse('2026-10-13T12:05:00Z'), 300).toISOString()).toBe('2026-10-13T12:05:00.000Z');
  });
});

describe('the missing textures (probe v3, the real JSON of the test scenes)', () => {
  it('a Redshift material only warns', () => {
    expect(missingTextures(PROBE_OK)).toEqual([{ file: 'rende-textura-que-nao-existe.png', owner: 'Textura faltando', materialType: 'redshift', inUse: true, blocks: false }]);
    expect(blockingMessage(PROBE_OK)).toBeNull();
    expect(summarizeProbe(PROBE_OK, null)?.blocked).toBeNull();
  });

  it('a standard C4D material in use blocks, and the sentence names the texture and the material', () => {
    expect(blockingTextures(PROBE_BLOCKED).map((texture) => [texture.file, texture.owner])).toEqual([['rende-chao-que-nao-existe.jpg', 'Chao padrao']]);
    expect(missingTextures(PROBE_BLOCKED)).toHaveLength(2);
    const message = blockingMessage(PROBE_BLOCKED);
    expect(message).toContain('rende-chao-que-nao-existe.jpg');
    expect(message).toContain('"Chao padrao"');
    expect(message).toContain('Fix it in the scene and upload again.');
    expect(missingTextureNote(blockingTextures(PROBE_BLOCKED)[0] as never)).toContain('Cinema 4D stops the render');
  });

  it('does not trust a loose `bloqueia`: the material has to be standard and in use', () => {
    const forged = { ok: true, assets: { lista: [{ arquivo: 'a.jpg', dono: 'M', usado: false, tipoMaterial: 'padrao', bloqueia: true }, { arquivo: 'b.jpg', dono: 'N', usado: true, tipoMaterial: 'redshift', bloqueia: true }] } };
    expect(blockingTextures(forged)).toEqual([]);
    expect(missingTextures({ ok: false })).toEqual([]);
  });
});

describe('the draft form', () => {
  const state: DraftState = { uploaded: true, probe: 'done', blocked: null, priorityCeiling: 75 };
  const form: DraftForm = { name: 'CENA04', framesMode: 'scene', frames: '', priority: '50' };

  it('two steps (14/10/2026): nothing goes before the analysis, in either mode; after it, the scene frames go', () => {
    expect(sendBlockReason(state, form)).toBeNull();
    expect(sendBlockReason({ ...state, probe: 'waiting' }, form)).toBe(WAIT_FOR_ANALYSIS);
    expect(sendBlockReason({ ...state, probe: 'reading' }, form)).toBe(WAIT_FOR_ANALYSIS);
  });

  it('typed frames wait for the analysis too, and have to parse', () => {
    expect(sendBlockReason({ ...state, probe: 'reading' }, { ...form, framesMode: 'custom', frames: '1-10' })).toBe(WAIT_FOR_ANALYSIS);
    expect(sendBlockReason(state, { ...form, framesMode: 'custom', frames: '1-10' })).toBeNull();
    expect(sendBlockReason(state, { ...form, framesMode: 'custom', frames: '1 10' })).not.toBeNull();
    expect(framesError('')).toContain('Type the frames');
    expect(framesError('1-50x2')).toBeNull();
  });

  it('blocks on the upload, the failed probe, the missing texture, the name and the priority ceiling (no frames per task since 16/10/2026)', () => {
    expect(sendBlockReason({ ...state, uploaded: false }, form)).toBe('Wait for the upload to finish.');
    expect(sendBlockReason({ ...state, probe: 'failed' }, form)).toContain("Couldn't read the scene");
    expect(sendBlockReason({ ...state, blocked: blockingMessage(PROBE_BLOCKED) }, form)).toContain('Fix it in the scene and upload again.');
    expect(sendBlockReason(state, { ...form, name: '  ' })).toBe('Give the job a name.');
    expect(sendBlockReason(state, { ...form, priority: '80' })).toBe('Your role can set priority up to 75.');
    expect(sendBlockReason({ ...state, priorityCeiling: 100 }, { ...form, priority: '80' })).toBeNull();
    expect(wholeNumber(' 12 ')).toBe(12);
    expect(wholeNumber('1.5')).toBeNull();
  });
});

describe('several takes at once (22/10/2026)', () => {
  const takes = [
    { name: 'Wide', frames: '0-4' },
    { name: 'Close', frames: '20-22' },
  ];
  it('one take is the usual count; two add up, one job each', () => {
    expect(takesPlan({ framesMode: 'scene', frames: '' }, [takes[0] ?? { name: '', frames: null }], null)).toEqual({ count: 5, note: 'Scene frames: 0-4 · 5 frames', jobs: 1 });
    expect(takesPlan({ framesMode: 'scene', frames: '' }, takes, null)).toEqual({ count: 8, note: 'Wide 0-4 · Close 20-22 · 8 frames in 2 jobs, one per take', jobs: 2 });
  });
  it('typed frames count once per take', () => {
    expect(takesPlan({ framesMode: 'custom', frames: '1-10' }, takes, null)).toEqual({ count: 20, note: '10 frames per take · 20 frames in 2 jobs, one per take', jobs: 2 });
    expect(takesPlan({ framesMode: 'custom', frames: '' }, takes, null)).toMatchObject({ count: null, jobs: 2 });
  });
});

describe('the upload, on screen and on retry', () => {
  it('says how far it went', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(268 * 1024 * 1024)).toBe('268 MB');
    expect(formatBytes(1.4 * 1024 ** 3)).toBe('1.4 GB');
    expect(uploadProgressLabel(50, 200)).toBe('Uploading 25% · 50 B of 200 B');
    expect(uploadProgressLabel(0, 0)).toBe('Starting the upload…');
  });

  it('retries the network and the 5xx, not the refusals', () => {
    expect(retryable(null)).toBe(true);
    expect(retryable(503)).toBe(true);
    expect(retryable(403)).toBe(false);
    expect(retryDelayMs(1)).toBe(1000);
    expect(retryDelayMs(10)).toBe(30_000);
  });
});

describe('the database backup', () => {
  it('turns the Prisma URL into PG* variables, without the Prisma-only parameters', () => {
    const { env, display } = pgEnvironment('postgresql://rende:s%40cret@postgres:5432/rende?schema=public&connection_limit=10');
    expect(env).toEqual({ PGHOST: 'postgres', PGPORT: '5432', PGDATABASE: 'rende', PGUSER: 'rende', PGPASSWORD: 's@cret' });
    expect(display).toBe('rende@postgres:5432/rende');
    expect(display).not.toContain('cret');
    expect(() => pgEnvironment('mysql://x@y/z')).toThrow('postgresql://');
  });

  it('checks the dump before uploading it', () => {
    const header = new TextEncoder().encode('PGDMP\u0001\u000e\u0000');
    expect(dumpProblem(header, MIN_DUMP_BYTES + 1)).toBeNull();
    expect(dumpProblem(header, 1500)).toContain('less than');
    expect(dumpProblem(new TextEncoder().encode('<html>  '), MIN_DUMP_BYTES + 1)).toContain('not a pg_dump');
  });

  it('runs every hour, and tries again sooner after a failure', () => {
    const now = new Date('2026-10-13T14:00:00Z');
    expect(nextBackupAt(now, true).getTime() - now.getTime()).toBe(BACKUP_EVERY_MS);
    expect(nextBackupAt(now, false).getTime() - now.getTime()).toBe(BACKUP_RETRY_MS);
  });
});

describe('the frame count, always in sight (14/10/2026)', () => {
  it('counts the scene frames and the typed ones, and says why when it cannot', () => {
    expect(framesPlan({ framesMode: 'scene', frames: '' }, '0-330')).toEqual({ count: 331, note: 'Scene frames: 0-330 · 331 frames' });
    expect(framesPlan({ framesMode: 'scene', frames: '' }, '260')).toEqual({ count: 1, note: 'Scene frames: 260 · 1 frame' });
    expect(framesPlan({ framesMode: 'scene', frames: '' }, null)).toEqual({ count: null, note: 'Scene frames: after the analysis.' });
    expect(framesPlan({ framesMode: 'custom', frames: '1-50x2' }, '0-330')).toEqual({ count: 25, note: '25 frames' });
    expect(framesPlan({ framesMode: 'custom', frames: '' }, '0-330').count).toBeNull();
    expect(framesPlan({ framesMode: 'custom', frames: '1 10' }, '0-330')).toMatchObject({ count: null });
    expect(frameCountLabel(1)).toBe('1 frame');
    expect(framesWithCount('120-360')).toBe('120-360 · 241 frames');
    expect(framesWithCount('weird')).toBe('weird');
    expect(currentFrameWarning(260)).toContain('only frame 260 renders');
  });

  it('names the draft by its analysis, and offers "Render N frames" only when it is analyzed and not blocked', () => {
    const current = { modo: 'current', inicio: 260, fim: 260, passo: 1 };
    const probe = { ok: true, render: { largura: 1920, altura: 1080, frames: current }, takes: [{ nome: 'Main', atual: true, frames: current }] };
    const draft: AnalysisJob = { status: 'DRAFT', probeAt: null, probeFailed: false, probe: null, take: null, framesFromScene: true, frameList: null, frameCount: 0 };
    expect(jobStatusView(draft)).toEqual({ label: 'Analyzing', tone: 'neutral' });
    expect(renderLabelOf(draft)).toBeNull();
    expect(jobStatusView({ ...draft, probeFailed: true }).label).toBe('Analysis failed');
    const ready = { ...draft, probeAt: new Date(), probe, frameList: '260', frameCount: 1 };
    expect(jobStatusView(ready)).toEqual({ label: 'Ready to render', tone: 'brand' });
    expect(renderLabelOf(ready)).toBe('Render 1 frame');
    // A cena em "Current Frame": é aviso, não bloqueio.
    expect(renderWarningOf(ready)).toContain('only frame 260 renders');
    expect(renderWarningOf({ ...ready, framesFromScene: false })).toBeNull();
    expect(jobStatusView({ ...ready, probe: PROBE_BLOCKED }).label).toBe('Scene blocked');
    expect(renderLabelOf({ ...ready, probe: PROBE_BLOCKED })).toBeNull();
    expect(jobStatusView({ ...ready, status: 'QUEUED' })).toEqual({ label: 'Queued', tone: 'neutral' });
    expect(renderLabelOf({ ...ready, status: 'QUEUED' })).toBeNull();
  });
});

describe('Render again: the first and the last frame (14/10/2026)', () => {
  it('opens a plain range as Range, and anything else as a list', () => {
    expect(simpleRange('230-350')).toEqual({ first: 230, last: 350 });
    expect(simpleRange('260')).toEqual({ first: 260, last: 260 });
    expect(simpleRange('1-50x2')).toBeNull();
    expect(simpleRange('1-10, 20')).toBeNull();
    expect(simpleRange('')).toBeNull();
  });

  it('counts the two fields, and says what is wrong in plain words', () => {
    expect(rangeText('230', '350')).toBe('230-350');
    expect(rangeText('260', '260')).toBe('260');
    expect(rangeText('230', ' ')).toBe('');
    expect(rangePlan('230', '350')).toEqual({ count: 121, note: '121 frames' });
    expect(rangePlan('260', '260')).toEqual({ count: 1, note: '1 frame' });
    expect(rangePlan('350', '230')).toEqual({ count: null, note: 'The last frame comes before the first one.' });
    expect(rangePlan('', '350').count).toBeNull();
    expect(rangePlan('2x', '350').count).toBeNull();
  });
});
