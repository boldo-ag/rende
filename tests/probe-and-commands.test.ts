import { describe, expect, it } from 'vitest';

import type { ProbeResult } from '@/lib/agent/protocol';
import { isRetryableTxError } from '@/lib/command';
import type { Actor, Ctx } from '@/lib/ctx';
import type { Db } from '@/lib/db/types';
import { ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { createJob, runJobAction, setJobPriority } from '@/lib/jobs/commands';
import { c4dVersionLabel, framesFromProbe, probeFrameRange, summarizeProbe } from '@/lib/jobs/probe';
import { createMachine } from '@/lib/machines/commands';

// ─────────────────────────────── o probe ───────────────────────────────

const range = (inicio: number, fim: number, passo = 1) => ({ modo: 'all', inicio, fim, passo });

const PROBE: ProbeResult = {
  ok: true,
  versaoC4D: 2026400,
  render: { largura: 1920, altura: 1080, frames: range(120, 360) },
  takes: [
    { nome: 'Main', atual: false, frames: range(120, 360) },
    { nome: 'Close-up', atual: true, frames: range(1, 50), largura: 1080, altura: 1920 },
    { nome: 'Broken', frames: { erro: 'RuntimeError' } },
  ],
  assets: { total: 8, faltando: 3, faltandoEmUso: 2, lista: [{ arquivo: 'C:\\gobos\\a.jpg', dono: 'Light', usado: true }, { arquivo: '1.png', usado: false }] },
};

describe('the frames of the scene, from the probe', () => {
  it('uses the take the job asked for', () => {
    expect(framesFromProbe(PROBE, 'Main')).toHaveLength(241);
    expect(probeFrameRange(PROBE, 'Main')).toMatchObject({ inicio: 120, fim: 360 });
  });

  it('uses the current take when the job named none', () => {
    expect(framesFromProbe(PROBE, null)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
  });

  it('falls back to the active render setting without takes', () => {
    const plain: ProbeResult = { ok: true, render: { frames: range(1, 99, 2) } };
    expect(framesFromProbe(plain, null)).toHaveLength(50);
  });

  it('refuses a take that is not in the scene, or a range that could not be read', () => {
    expect(() => framesFromProbe(PROBE, 'Wide')).toThrow('The take "Wide" is not in the scene.');
    expect(() => framesFromProbe(PROBE, 'Broken')).toThrow(ValidationError);
    expect(() => framesFromProbe({ ok: true, render: { erro: 'x' } }, null)).toThrow("The scene's frame range could not be read.");
    expect(() => framesFromProbe({ ok: true, render: { frames: range(10, 1) } }, null)).toThrow('goes backwards');
  });

  it('sums the probe up for the screen', () => {
    expect(summarizeProbe(PROBE, null)).toEqual({
      resolution: '1080 × 1920',
      sceneFrames: '1-50',
      currentFrame: null,
      missing: 3,
      missingInUse: 2,
      missingFiles: ['a.jpg', '1.png'],
      // O probe v2 não diz o tipo do material: nada bloqueia.
      missingTextures: [
        { file: 'a.jpg', owner: 'Light', materialType: null, inUse: true, blocks: false },
        { file: '1.png', owner: null, materialType: null, inUse: false, blocks: false },
      ],
      blocked: null,
      takes: [
        { name: 'Main', current: false },
        { name: 'Close-up', current: true },
        { name: 'Broken', current: false },
      ],
      c4dVersion: '2026.4',
    });
    expect(summarizeProbe(PROBE, 'Main')?.resolution).toBe('1920 × 1080');
    expect(summarizeProbe(null, null)).toBeNull();
    expect(summarizeProbe({ ok: false }, null)).toBeNull();
    expect(c4dVersionLabel(2026401)).toBe('2026.4.1');
  });
});

// ─────────────────────────────── os comandos, com um Ctx falso ───────────────────────────────

const NOW = new Date('2026-10-12T15:00:00Z');
const ANA: Actor = { kind: 'user', id: 'ana', email: 'ana@example.com', role: 'ARTIST' };
const BIA: Actor = { kind: 'user', id: 'bia', email: 'bia@example.com', role: 'ARTIST' };
const MACHINE: Actor = { kind: 'machine', id: 'm1', name: 'TOWER-01' };

/**
 * Um banco que só sabe achar o job #12 (da Ana) e anota toda tentativa de escrita: as travas de
 * permissão e de entrada têm que recusar ANTES de qualquer escrita.
 */
function fakeCtx(user: Actor): { ctx: Ctx; writes: string[] } {
  const writes: string[] = [];
  const write = (what: string) => async () => {
    writes.push(what);
    throw new Error(`unexpected write: ${what}`);
  };
  const db = {
    job: {
      findUnique: async ({ where }: { where: { number: number } }) => (where.number === 12 ? { id: 'job12', ownerId: 'ana' } : null),
      create: write('job.create'),
      update: write('job.update'),
    },
    task: { create: write('task.create'), updateMany: write('task.updateMany') },
    machine: { create: write('machine.create'), findFirst: write('machine.findFirst') },
  } as unknown as Db;
  return { ctx: { db, user, now: NOW }, writes };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

describe('job commands refuse before they write', () => {
  it('stops someone who does not own the job', async () => {
    const { ctx, writes } = fakeCtx(BIA);
    expect(await rejection(runJobAction(ctx, { number: 12, action: 'pause' }))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(setJobPriority(ctx, { number: '12', priority: 40 }))).toBeInstanceOf(ForbiddenError);
    expect(writes).toEqual([]);
  });

  it('answers 404 for a job that does not exist, and 422 for an action that does not', async () => {
    const { ctx } = fakeCtx(ANA);
    expect(await rejection(runJobAction(ctx, { number: 99, action: 'pause' }))).toBeInstanceOf(NotFoundError);
    expect(await rejection(runJobAction(ctx, { number: 12, action: 'explode' }))).toBeInstanceOf(ValidationError);
    expect(await rejection(runJobAction(ctx, { number: 'abc', action: 'pause' }))).toBeInstanceOf(ValidationError);
  });

  it('keeps the urgent range for admins, even on their own job', async () => {
    const { ctx, writes } = fakeCtx(ANA);
    const error = await rejection(setJobPriority(ctx, { number: 12, priority: 80 }));
    expect(error).toBeInstanceOf(ForbiddenError);
    expect((error as ForbiddenError).message).toContain('up to 75');
    expect(writes).toEqual([]);
  });

  it('checks a new job: the priority ceiling, the frames and the chunk', async () => {
    const { ctx, writes } = fakeCtx(ANA);
    const base = { name: 'Teste', sceneFile: 'a.c4d' };
    expect(await rejection(createJob(ctx, { ...base, priority: 76 }))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(createJob(ctx, { ...base, frames: '1 10' }))).toBeInstanceOf(ValidationError);
    expect(await rejection(createJob(ctx, { ...base, frames: '1-10', chunkSize: 0 }))).toBeInstanceOf(ValidationError);
    expect(await rejection(createJob(ctx, { name: '', sceneFile: 'a.c4d' }))).toBeInstanceOf(ValidationError);
    expect(writes).toEqual([]);
  });

  it('never lets a machine token run a person command', async () => {
    const { ctx } = fakeCtx(MACHINE);
    expect(await rejection(runJobAction(ctx, { number: 12, action: 'cancel' }))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(createJob(ctx, { name: 'x', sceneFile: 'a.c4d' }))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(createMachine(ctx, { name: 'X', kind: 'TOWER' }))).toBeInstanceOf(ForbiddenError);
  });

  it('keeps machines for admins, and checks the name', async () => {
    const { ctx, writes } = fakeCtx(ANA);
    expect(await rejection(createMachine(ctx, { name: 'TOWER-01', kind: 'TOWER' }))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(createMachine(ctx, { name: 'tower 01', kind: 'TOWER' }))).toBeInstanceOf(ValidationError);
    expect(writes).toEqual([]);
  });
});

describe('isRetryableTxError — what runInTx repeats', () => {
  it('repeats a deadlock and a serialization conflict, from Prisma or from the adapter', () => {
    expect(isRetryableTxError({ code: 'P2034' })).toBe(true);
    expect(isRetryableTxError({ code: 'P2010', meta: { driverAdapterError: { cause: { originalCode: '40P01' } } } })).toBe(true);
    expect(isRetryableTxError({ code: 'P2010', meta: { driverAdapterError: { cause: { code: '40001' } } } })).toBe(true);
  });

  it('does not repeat anything else', () => {
    expect(isRetryableTxError(new Error('boom'))).toBe(false);
    expect(isRetryableTxError({ code: 'P2002' })).toBe(false);
    expect(isRetryableTxError({ code: 'P2010', meta: { driverAdapterError: { cause: { originalCode: '23505' } } } })).toBe(false);
    expect(isRetryableTxError(null)).toBe(false);
  });
});
