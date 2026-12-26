/**
 * AS MINIATURAS DOS FRAMES (16/10/2026) no banco de verdade (`npm run test:db`): o card da página do job
 * aponta para a miniatura do painel (o PNG inteiro fica para o visor); a miniatura é um WebP de 480 px,
 * feito uma vez e guardado no R2; só o dono e o admin a veem; o EXR e o frame que o R2 já apagou não têm.
 */
import sharp from 'sharp';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { claim, frame } from '@/lib/agent/api';
import { NotFoundError } from '@/lib/errors';
import { framePreview, makePreview, PREVIEW_WIDTH } from '@/lib/jobs/frame-preview';
import { getJobDetail } from '@/lib/jobs/read';

import { fakeStorage, type FakeStorage } from '../support/fake-storage';
import { at, machineCtx, makeJob, makeMachine, makeUser, openDb, resetDb, skipProbes, T0, userCtx, type UserActor } from './support';

const db = openDb();
let admin: UserActor;
let ana: UserActor;
let bia: UserActor;
let storage: FakeStorage;

beforeEach(async () => {
  await resetDb(db);
  admin = await makeUser(db, 'admin@example.com', 'ADMIN');
  ana = await makeUser(db, 'ana@example.com', 'ARTIST');
  bia = await makeUser(db, 'bia@example.com', 'ARTIST');
  storage = fakeStorage();
});

afterAll(async () => {
  await db.$disconnect();
});

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

function png(width: number, height: number): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 4, background: { r: 120, g: 40, b: 200, alpha: 1 } } }).png().toBuffer();
}

/** Um job da Ana com o frame 1 já entregue: o PNG (de verdade, 1920 × 1080) e o Cryptomatte em EXR. */
async function jobWithFrame() {
  const job = await makeJob(userCtx(db, ana, T0), { name: 'Thumbs', frames: '1-2', submit: true });
  await skipProbes(db);
  const machine = await makeMachine(db, 'TOWER-THUMB');
  const task = (await claim(machineCtx(db, machine, at(1)), {})).task;
  if (task === null) throw new Error('no task');
  const image = await png(1920, 1080);
  const pngKey = `frames/job-${job.number}/shot0001.png`;
  const exrKey = `frames/job-${job.number}/AOV/shot_AOV_Cryptomatte0001.exr`;
  storage.putBytes(pngKey, image);
  storage.putObject(exrKey, 900);
  await frame(machineCtx(db, machine, at(10)), task.id, {
    frame: 1,
    files: [
      { name: 'shot0001.png', bytes: image.length, key: pngKey },
      { name: 'AOV/shot_AOV_Cryptomatte0001.exr', bytes: 900, key: exrKey },
    ],
  });
  const outputs = await db.outputFile.findMany({ where: { jobId: job.id }, select: { id: true, name: true } });
  const id = (name: string): string => outputs.find((output) => output.name === name)?.id ?? '';
  return { job, pngKey, pngId: id('shot0001.png'), exrId: id('AOV/shot_AOV_Cryptomatte0001.exr') };
}

describe('frame previews', () => {
  it('the card points to the preview; the viewer keeps the whole PNG', async () => {
    const { job, pngId } = await jobWithFrame();
    const detail = await getJobDetail({ ...userCtx(db, ana, at(11)), storage }, { number: job.number });
    expect(detail?.cards.map((card) => card.url)).toEqual([`/api/jobs/${job.number}/previews/${pngId}`]);
    expect(detail?.images.map((image) => image.url)).toEqual([expect.stringContaining(`fake://get/frames/job-${job.number}/shot0001.png`)]);
  });

  it('makes a 480 px WebP once, keeps it in the bucket, and reads it from there afterwards', async () => {
    const { job, pngKey, pngId } = await jobWithFrame();
    const ctx = { ...userCtx(db, ana, at(11)), storage };
    const first = await framePreview(ctx, { number: String(job.number), output: pngId });
    const meta = await sharp(first).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['webp', PREVIEW_WIDTH, 270]);
    expect(first.byteLength).toBeLessThan(20_000);
    const key = `previews/job-${job.number}/${pngId}.webp`;
    expect(storage.objects.get(key)).toEqual({ sizeBytes: first.byteLength, contentType: 'image/webp' });

    const second = await framePreview(ctx, { number: job.number, output: pngId });
    expect(Buffer.from(second).equals(Buffer.from(first))).toBe(true);
    // O PNG foi lido uma vez só: a segunda saiu do R2.
    expect(storage.reads.filter((read) => read.key === pngKey)).toHaveLength(1);
  });

  it('only the owner and the admin, only PNG and JPEG, and nothing once the bucket lost the frame', async () => {
    const { job, pngKey, pngId, exrId } = await jobWithFrame();
    expect(await rejection(framePreview({ ...userCtx(db, bia, at(11)), storage }, { number: job.number, output: pngId }))).toBeInstanceOf(NotFoundError);
    await expect(framePreview({ ...userCtx(db, admin, at(11)), storage }, { number: job.number, output: pngId })).resolves.toBeInstanceOf(Uint8Array);
    expect(await rejection(framePreview({ ...userCtx(db, ana, at(11)), storage }, { number: job.number, output: exrId }))).toBeInstanceOf(NotFoundError);
    expect(await rejection(framePreview({ ...userCtx(db, ana, at(11)), storage }, { number: job.number + 1, output: pngId }))).toBeInstanceOf(NotFoundError);

    await storage.remove(`previews/job-${job.number}/${pngId}.webp`);
    await storage.remove(pngKey);
    expect(await rejection(framePreview({ ...userCtx(db, ana, at(11)), storage }, { number: job.number, output: pngId }))).toBeInstanceOf(NotFoundError);
  });

  it('never makes a small frame bigger', async () => {
    const meta = await sharp(await makePreview(await png(300, 200))).metadata();
    expect([meta.width, meta.height]).toEqual([300, 200]);
  });
});
