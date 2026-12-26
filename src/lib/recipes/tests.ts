/**
 * OS TESTES DE RECEITA (21/12/2026, etapa 4 de notas internas).
 *
 * O admin (pelo `test_recipe` do MCP) manda uma receita, salva ou não, para UMA máquina que ele escolhe. O
 * agente daquela máquina procura o programa e, com a cena de um job, renderiza 1 frame. Ele devolve o log, as
 * linhas que bateram com cada padrão do `log:`, os arquivos que saíram e a imagem, que vira uma miniatura.
 *
 * O teste fica FORA da fila dos jobs (a tabela `RecipeTest`): não conta falha da máquina nem do job, e não
 * espera prioridade. A pista 0 da máquina pergunta por ele entre uma tarefa e outra (`tests/claim`), mesmo
 * com o "Takes jobs" desligado: o admin escolheu a máquina. Um teste por máquina de cada vez.
 *
 * O teste que ninguém pega em `QUEUE_MINUTES`, ou que passa do tempo dele mais `GRACE_MINUTES` rodando (o
 * agente morreu), vira `EXPIRED` na próxima vez que alguém olha (`expireStale`).
 */

import { createHash } from 'node:crypto';

import { z } from 'zod';

import type { AgentCtx } from '@/lib/agent/context';
import { MAX_TEST_MINUTES, RecipeTestResult, TestPreviewUrlRequest, type ClaimedTest, type TestCompleteRequestInput, type TestPreviewUrlResponse } from '@/lib/agent/protocol';
import { requireMachineAdmin } from '@/lib/auth/permissions';
import { parseInput } from '@/lib/command';
import { requireUser, type Ctx } from '@/lib/ctx';
import type { Db, Prisma, RecipeTestStatus } from '@/lib/db/types';
import { ConflictError, NotFoundError } from '@/lib/errors';
import { isOlderVersion } from '@/lib/desktop/version-gate';
import { parseFrames } from '@/lib/frames';
import { makePreview } from '@/lib/jobs/frame-preview';
import { isBucketSceneKey } from '@/lib/jobs/queue';
import { outputContentType, recipeTestKey, recipeTestPreviewKey } from '@/lib/storage/keys';
import { isMissingObject, type Storage } from '@/lib/storage/s3';

import { validateRecipe } from './validate';

/** O agente que roda os testes. */
export const TEST_AGENT_VERSION = '0.22.0';
/** O teste que nenhuma máquina pegou em tanto tempo vira `EXPIRED`. */
export const QUEUE_MINUTES = 60;
/** A folga depois do tempo do teste antes de ele virar `EXPIRED` (o agente morreu no meio). */
export const GRACE_MINUTES = 15;
/** O tempo padrão de um teste: o render de 1 frame. */
export const DEFAULT_TEST_MINUTES = 30;
/** O link de leitura da cena (o mesmo das tarefas) e o de subir a imagem. */
const SCENE_URL_SECONDS = 3600;
const PREVIEW_URL_SECONDS = 900;
/** Um teste que passou vale para salvar a receita por tanto tempo. */
export const TEST_VALID_DAYS = 7;

/** O SHA-256 do YAML, com as quebras de linha do Unix e sem o espaço do fim: o mesmo texto do teste e do `save`. */
export function yamlHash(yaml: string): string {
  return createHash('sha256').update(yaml.replace(/\r\n?/gu, '\n').trimEnd(), 'utf8').digest('hex');
}

// ─────────────────────────────── Mandar um teste (o admin) ───────────────────────────────

export const StartRecipeTestInput = z.object({
  yaml: z.string().min(1).max(200_000),
  /** O nome da máquina (`TOWER-02`). */
  machine: z.string().trim().min(1).max(64),
  /** O job de onde vem a cena. Sem ele, o agente só procura o programa. */
  job: z.number().int().positive().optional(),
  /** O frame a renderizar (padrão: o primeiro do job). */
  frame: z.number().int().min(-1_000_000).max(1_000_000).optional(),
  timeoutMinutes: z.number().int().min(1).max(MAX_TEST_MINUTES).optional(),
});
export type StartRecipeTestInput = z.input<typeof StartRecipeTestInput>;

export interface StartedTest {
  readonly id: string;
  readonly status: RecipeTestStatus;
  readonly machine: string;
  readonly recipe: { readonly id: string; readonly version: number };
  readonly job: number | null;
  readonly frame: number | null;
  /** O que pode atrasar o teste (o agente velho, a máquina fora do ar). */
  readonly notes: readonly string[];
}

export async function startRecipeTest(ctx: Ctx, input: unknown): Promise<StartedTest> {
  const data = parseInput(StartRecipeTestInput, input);
  requireMachineAdmin(ctx.user);
  const actor = requireUser(ctx);
  const checked = validateRecipe(data.yaml);
  if (checked.recipe === null) {
    const first = checked.errors.slice(0, 3).map((issue) => `${issue.path === '' ? '' : `${issue.path}: `}${issue.message}`);
    throw new ConflictError('RECIPE_INVALID', `The recipe has ${checked.errors.length} error${checked.errors.length === 1 ? '' : 's'}: ${first.join('; ')}.`, { hint: 'Call validate_recipe and fix every error first.' });
  }
  const recipe = checked.recipe;
  const machine = await ctx.db.machine.findFirst({
    where: { name: { equals: data.machine, mode: 'insensitive' }, removedAt: null },
    select: { id: true, name: true, agentVersion: true, lastSeenAt: true, enabled: true },
  });
  if (machine === null) throw new NotFoundError('Machine', data.machine, { hint: 'Check the name in the list of machines.' });
  if (data.frame !== undefined && data.job === undefined) throw new ConflictError('TEST_FRAME_WITHOUT_JOB', 'A frame needs a job: the scene comes from a job.', { hint: 'Choose a job whose scene this renderer can open, or leave the frame out to only find the program.' });

  await expireStale(ctx.db, ctx.now);
  const busy = await ctx.db.recipeTest.findFirst({ where: { machineId: machine.id, status: { in: ['QUEUED', 'RUNNING'] } }, select: { id: true, status: true } });
  if (busy !== null) {
    throw new ConflictError('TEST_BUSY', `${machine.name} already has a test ${busy.status === 'QUEUED' ? 'waiting' : 'running'} (${busy.id}).`, { hint: 'Wait for it to end, then test again.' });
  }

  let job: { id: string; number: number; frame: number; take: string | null } | null = null;
  if (data.job !== undefined) {
    const row = await ctx.db.job.findFirst({ where: { number: data.job, deletedAt: null }, select: { id: true, number: true, sceneKey: true, frameList: true, take: true } });
    if (row === null) throw new NotFoundError('Job', `#${data.job}`, { hint: 'Check the number in the list of jobs.' });
    if (row.sceneKey === null) throw new ConflictError('TEST_NO_SCENE', `Job #${row.number} has no scene the machines can download.`, { hint: 'Use a job sent from the Rende panel.' });
    const first = data.frame ?? firstFrame(row.frameList);
    if (first === null) throw new ConflictError('TEST_NO_FRAME', `Job #${row.number} has no frames yet.`, { hint: 'Say which frame to render.' });
    job = { id: row.id, number: row.number, frame: first, take: row.take };
  }

  const created = await ctx.db.recipeTest.create({
    data: {
      recipeId: recipe.id,
      recipeVersion: recipe.version,
      yaml: data.yaml,
      yamlHash: yamlHash(data.yaml),
      machineId: machine.id,
      jobId: job?.id ?? null,
      frame: job?.frame ?? null,
      take: job?.take ?? null,
      timeoutMinutes: data.timeoutMinutes ?? DEFAULT_TEST_MINUTES,
      createdById: actor.id,
      createdAt: ctx.now,
    },
    select: { id: true, status: true },
  });

  const notes: string[] = [];
  if (machine.agentVersion === null || isOlderVersion(machine.agentVersion, TEST_AGENT_VERSION)) {
    notes.push(`The agent on ${machine.name} is ${machine.agentVersion ?? 'unknown'}: tests need ${TEST_AGENT_VERSION} or newer. Ask an admin to "Update agent" on the machine page; until then the test waits.`);
  }
  if (machine.lastSeenAt === null || ctx.now.getTime() - machine.lastSeenAt.getTime() > 3 * 60_000) notes.push(`${machine.name} has not been heard for a while: the test waits until it is back (up to ${QUEUE_MINUTES} minutes).`);
  if (!machine.enabled) notes.push(`${machine.name} does not take jobs now; it still takes this test.`);
  return { id: created.id, status: created.status, machine: machine.name, recipe: { id: recipe.id, version: recipe.version }, job: job?.number ?? null, frame: job?.frame ?? null, notes };
}

function firstFrame(frameList: string | null): number | null {
  if (frameList === null || frameList.trim() === '') return null;
  try {
    return parseFrames(frameList)[0] ?? null;
  } catch {
    return null;
  }
}

/** O teste parado demais vira `EXPIRED`: o que ninguém pegou, e o que passou do tempo rodando. */
export async function expireStale(db: Db, now: Date): Promise<number> {
  const queued = await db.recipeTest.updateMany({
    where: { status: 'QUEUED', createdAt: { lt: new Date(now.getTime() - QUEUE_MINUTES * 60_000) } },
    data: { status: 'EXPIRED', finishedAt: now },
  });
  const running = await db.recipeTest.findMany({ where: { status: 'RUNNING' }, select: { id: true, claimedAt: true, timeoutMinutes: true } });
  const lost = running.filter((test) => test.claimedAt !== null && now.getTime() - test.claimedAt.getTime() > (test.timeoutMinutes + GRACE_MINUTES) * 60_000).map((test) => test.id);
  const gone = lost.length === 0 ? { count: 0 } : await db.recipeTest.updateMany({ where: { id: { in: lost }, status: 'RUNNING' }, data: { status: 'EXPIRED', finishedAt: now } });
  return queued.count + gone.count;
}

// ─────────────────────────────── O agente ───────────────────────────────

/** A pista 0 pergunta: o teste mais velho desta máquina, já marcado como dela (`RUNNING`). */
export async function claimRecipeTest(ctx: AgentCtx): Promise<ClaimedTest | null> {
  await expireStale(ctx.db, ctx.now);
  const test = await ctx.db.recipeTest.findFirst({
    where: { machineId: ctx.user.id, status: 'QUEUED' },
    orderBy: { createdAt: 'asc' },
    select: { id: true, yaml: true, frame: true, take: true, timeoutMinutes: true, job: { select: { number: true, sceneFile: true, sceneKey: true, sceneBytes: true, sceneHash: true } } },
  });
  if (test === null) return null;
  const taken = await ctx.db.recipeTest.updateMany({ where: { id: test.id, status: 'QUEUED' }, data: { status: 'RUNNING', claimedAt: ctx.now } });
  if (taken.count === 0) return null;
  await ctx.db.machine.update({ where: { id: ctx.user.id }, data: { lastSeenAt: ctx.now } });
  const job = test.job;
  const url = job !== null && ctx.storage !== undefined && isBucketSceneKey(job.sceneKey) ? await ctx.storage.signGet(job.sceneKey, { expiresIn: SCENE_URL_SECONDS }) : null;
  return {
    id: test.id,
    yaml: test.yaml,
    scene: job === null ? null : { jobNumber: job.number, file: job.sceneFile, key: job.sceneKey, bytes: job.sceneBytes === null ? null : Number(job.sceneBytes), hash: job.sceneHash, url },
    frame: test.frame,
    take: test.take,
    timeoutMinutes: test.timeoutMinutes,
  };
}

/** O teste que a máquina segura, ou 409. */
async function heldTest(ctx: AgentCtx, testId: string): Promise<{ id: string }> {
  const test = await ctx.db.recipeTest.findUnique({ where: { id: testId }, select: { id: true, machineId: true, status: true } });
  if (test === null || test.machineId !== ctx.user.id || test.status !== 'RUNNING') {
    throw new ConflictError('TEST_NOT_HELD', 'This test is not running on this machine anymore.');
  }
  return test;
}

const TestIdParam = z.string().trim().min(1).max(64);

/** O agente terminou: o resultado fica, e o teste vira `PASSED` ou `FAILED`. */
export async function completeRecipeTest(ctx: AgentCtx, testId: unknown, input: TestCompleteRequestInput): Promise<void> {
  const test = await heldTest(ctx, parseInput(TestIdParam, testId));
  const result = RecipeTestResult.parse(input.result);
  await ctx.db.recipeTest.update({
    where: { id: test.id },
    data: { status: result.passed ? 'PASSED' : 'FAILED', result: result as unknown as Prisma.InputJsonValue, finishedAt: ctx.now },
  });
  await ctx.db.machine.update({ where: { id: ctx.user.id }, data: { lastSeenAt: ctx.now } });
}

/** O link (PUT) para subir a imagem do teste. A chave fica no teste já agora. */
export async function signRecipeTestPreview(ctx: AgentCtx, testId: unknown, input: unknown): Promise<TestPreviewUrlResponse> {
  const test = await heldTest(ctx, parseInput(TestIdParam, testId));
  const { name, bytes } = parseInput(TestPreviewUrlRequest, input);
  if (ctx.storage === undefined) throw new ConflictError('NO_STORAGE', 'The farm storage is not configured on this server.');
  const key = recipeTestKey(test.id, name);
  const contentType = outputContentType(name);
  const url = await ctx.storage.signPut(key, { contentType, contentLength: bytes, expiresIn: PREVIEW_URL_SECONDS });
  await ctx.db.recipeTest.update({ where: { id: test.id }, data: { previewKey: key } });
  return { url, contentType };
}

// ─────────────────────────────── Ler o resultado (o admin) ───────────────────────────────

export interface RecipeTestView {
  readonly id: string;
  readonly status: RecipeTestStatus;
  readonly machine: string;
  readonly recipe: { readonly id: string; readonly version: number };
  readonly job: number | null;
  readonly frame: number | null;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  /** O que dizer, em uma frase. */
  readonly summary: string;
  readonly result: RecipeTestResult | null;
  readonly hasPreview: boolean;
}

export async function getRecipeTest(ctx: Ctx, id: string): Promise<RecipeTestView> {
  requireMachineAdmin(ctx.user);
  await expireStale(ctx.db, ctx.now);
  const test = await ctx.db.recipeTest.findUnique({
    where: { id },
    select: {
      id: true,
      status: true,
      recipeId: true,
      recipeVersion: true,
      frame: true,
      createdAt: true,
      claimedAt: true,
      finishedAt: true,
      result: true,
      previewKey: true,
      timeoutMinutes: true,
      machine: { select: { name: true } },
      job: { select: { number: true } },
    },
  });
  if (test === null) throw new NotFoundError('Recipe test', id, { hint: 'test_recipe returns the id of each test.' });
  const parsed = test.result === null ? null : RecipeTestResult.safeParse(test.result);
  const result = parsed?.success === true ? parsed.data : null;
  return {
    id: test.id,
    status: test.status,
    machine: test.machine.name,
    recipe: { id: test.recipeId, version: test.recipeVersion },
    job: test.job?.number ?? null,
    frame: test.frame,
    createdAt: test.createdAt.toISOString(),
    startedAt: test.claimedAt?.toISOString() ?? null,
    finishedAt: test.finishedAt?.toISOString() ?? null,
    summary: summaryOf(test.status, test.claimedAt, test.machine.name, result, test.timeoutMinutes),
    result,
    hasPreview: test.previewKey !== null,
  };
}

function summaryOf(status: RecipeTestStatus, claimedAt: Date | null, machine: string, result: RecipeTestResult | null, timeoutMinutes: number): string {
  switch (status) {
    case 'QUEUED':
      return `Waiting for ${machine} to pick it up (it asks between two tasks).`;
    case 'RUNNING':
      return `Running on ${machine} (up to ${timeoutMinutes} minutes).`;
    case 'PASSED':
      return result?.reason ?? 'It passed.';
    case 'FAILED':
      return result?.reason ?? 'It failed.';
    case 'EXPIRED':
      return claimedAt === null
        ? `${machine} did not pick it up in ${QUEUE_MINUTES} minutes (offline, or its agent is older than ${TEST_AGENT_VERSION}).`
        : `${machine} started it and stopped answering (the agent stopped or the machine restarted).`;
  }
}

/** A miniatura WebP do frame do teste (feita na primeira vez, guardada ao lado). `null`: não tem imagem. */
export async function recipeTestPreview(ctx: Ctx, id: string): Promise<Uint8Array | null> {
  requireMachineAdmin(ctx.user);
  const storage = ctx.storage;
  if (storage === undefined) return null;
  const test = await ctx.db.recipeTest.findUnique({ where: { id }, select: { id: true, previewKey: true, status: true } });
  if (test === null || test.previewKey === null || (test.status !== 'PASSED' && test.status !== 'FAILED')) return null;
  const key = recipeTestPreviewKey(test.id);
  const kept = await readAll(storage, key).catch((error: unknown) => (isMissingObject(error) ? null : Promise.reject(error)));
  if (kept !== null) return kept;
  const source = await readAll(storage, test.previewKey).catch((error: unknown) => (isMissingObject(error) ? null : Promise.reject(error)));
  if (source === null) return null;
  const preview = await makePreview(source);
  await storage.put(key, preview, 'image/webp', preview.byteLength);
  return preview;
}

async function readAll(storage: Storage, key: string): Promise<Uint8Array> {
  const { body } = await storage.read(key);
  const chunks: Uint8Array[] = [];
  for await (const chunk of body) chunks.push(chunk);
  return Buffer.concat(chunks);
}

/**
 * Um teste que passou com este mesmo texto nos últimos `TEST_VALID_DAYS` dias, e que renderizou um frame (com
 * job): o `save_recipe` de uma receita ligada pede isso.
 */
export async function passedTestOf(db: Db, yaml: string, now: Date): Promise<{ id: string; machine: string } | null> {
  const test = await db.recipeTest.findFirst({
    where: { yamlHash: yamlHash(yaml), status: 'PASSED', jobId: { not: null }, finishedAt: { gte: new Date(now.getTime() - TEST_VALID_DAYS * 86_400_000) } },
    orderBy: { finishedAt: 'desc' },
    select: { id: true, machine: { select: { name: true } } },
  });
  return test === null ? null : { id: test.id, machine: test.machine.name };
}
