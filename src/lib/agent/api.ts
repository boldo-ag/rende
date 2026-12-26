/**
 * A API DO AGENTE, do lado do servidor: uma função por rota de `/api/agent/*`, cada uma validando
 * o corpo com o esquema de `protocol.ts` e devolvendo a resposta do protocolo. As regras da fila
 * moram em `src/lib/jobs/queue.ts`; aqui é só a ponte.
 *
 * A máquina age SÓ sobre a tarefa que ela segura: fim, falha, `yield` ou frame de tarefa que não é
 * mais dela é 409 (`TASK_NOT_HELD`) e não muda nada; o sinal de vida responde `stop: true`.
 */

import { z } from 'zod';

import { licenseReleased, markCloudReady, releaseRequested } from '@/lib/cloud/vms';
import { parseInput } from '@/lib/command';
import type { Prisma } from '@/lib/db/types';
import { completeTask, claimTask, failTask, heartbeatTask, releaseTask, saveFrame, signTaskOutputs, yieldTask } from '@/lib/jobs/queue';

import { DEFAULT_RECIPE, farmRecipes, noteMachineRecipes } from '@/lib/recipes/store';
import { claimRecipeTest, completeRecipeTest, signRecipeTestPreview } from '@/lib/recipes/tests';
import type { AgentCtx } from './context';
import {
  ClaimRequest,
  CompleteRequest,
  FailRequest,
  FrameRequest,
  HeartbeatRequest,
  HelloRequest,
  ReleaseRequest,
  StatusRequest,
  TestCompleteRequest,
  UploadUrlsRequest,
  YieldRequest,
  type ClaimResponse,
  type CompleteResponse,
  type FailResponse,
  type FrameResponse,
  type HeartbeatResponse,
  type HelloResponse,
  type ReleaseResponse,
  RecipesRequest,
  type RecipesResponse,
  type StatusResponse,
  type TestClaimResponse,
  type TestCompleteResponse,
  type TestPreviewUrlResponse,
  type UploadUrlsResponse,
  type YieldResponse,
} from './protocol';

/** O id da tarefa no caminho (`/api/agent/tasks/:id/complete`). */
const TaskIdParam = z.string().trim().min(1).max(64);

/** A máquina se apresenta: grava o que ela é e devolve o nome dela e os tempos. */
export async function hello(ctx: AgentCtx, input: unknown): Promise<HelloResponse> {
  const data = parseInput(HelloRequest, input);
  const machine = await ctx.db.machine.update({
    where: { id: ctx.user.id },
    data: {
      // O "Update agent" (marco 8) e o "Restart machine" (marco 9) acabam aqui: o agente que se
      // apresenta é o que reiniciou.
      updateRequestedAt: null,
      restartRequestedAt: null,
      os: data.os,
      hostname: data.hostname,
      agentVersion: data.agentVersion,
      c4dVersion: data.c4dVersion,
      gpuCount: data.gpuCount,
      gpuNames: data.gpuNames,
      renderLanes: data.renderLanes,
      // O agente de antes não manda a versão do Redshift: a máquina fica como estava.
      ...(data.redshiftVersion === undefined ? {} : { redshiftVersion: data.redshiftVersion }),
      lastSeenAt: ctx.now,
    },
    select: { id: true, name: true, enabled: true, kind: true },
  });
  // As receitas que o agente roda (21/12/2026). O de antes não diz: o Redshift (com o C4D).
  const recipes = data.recipes?.map((recipe) => recipe.id) ?? (data.c4dVersion === null ? [] : [DEFAULT_RECIPE]);
  await noteMachineRecipes(ctx.db, machine.id, recipes, ctx.now);
  // A máquina da nuvem que se apresenta está pronta (marco 11).
  if (machine.kind === 'CLOUD') await markCloudReady(ctx, machine.id);
  // `probeSlot`: este servidor aceita o lado de probe no `claim` (marco 5); `liveFrames`, a rota
  // `tasks/:id/frames` (os frames ao vivo, 0.7.0); `renderLanes`, as pistas que a máquina pediu
  // (0.8.0) — cada uma pede com a dela no `claim`.
  // `maintenance` (marco 9): a rota `status`, o estado da máquina e os pedidos do admin.
  // `recipes` (21/12/2026): o `claim` aceita `recipes`, e a tarefa vem com a receita do job.
  // `recipeTests` (21/12/2026, etapa 4): a pista 0 pergunta em `tests/claim` se há um teste de receita para ela.
  // `recipeSync` (etapa 5): a rota `recipes` — as receitas do banco que o agente procura na máquina.
  return { machine: { id: machine.id, name: machine.name, enabled: machine.enabled }, ...ctx.timing, probeSlot: true, liveFrames: true, renderLanes: data.renderLanes, maintenance: true, recipes: true, recipeTests: true, recipeSync: true };
}

/**
 * As receitas do banco (etapa 5, `POST /api/agent/recipes`): grava as que o agente achou na máquina (a linha de
 * `MachineRecipe`, desligada até o admin ligar) e devolve o texto das que estão ligadas na farm.
 */
export async function syncRecipes(ctx: AgentCtx, input: unknown): Promise<RecipesResponse> {
  const data = parseInput(RecipesRequest, input);
  await noteMachineRecipes(ctx.db, ctx.user.id, data.found.map((recipe) => recipe.id), ctx.now);
  return { recipes: await farmRecipes(ctx.db) };
}

/**
 * Pede tarefa num dos dois lados (`slot`; sem ele, `render`) e, no de render, numa pista (`lane`; sem
 * ela, 0), pulando os jobs cuja cena não coube na máquina (`skipJobs`, 0.12.0).
 */
export async function claim(ctx: AgentCtx, input: unknown): Promise<ClaimResponse> {
  const { slot, lane, skipJobs, upscale, recipes, probeScenes, redshiftVersion } = parseInput(ClaimRequest, input);
  // O admin pediu "Update agent" (marco 8): nada novo sai para ela, e o agente vai se atualizar.
  if (await updateRequested(ctx)) return { task: null, update: true };
  // A versão do Redshift que o agente viu no último render (13/11/2026): a fila escolhe por ela.
  if (typeof redshiftVersion === 'string') await ctx.db.machine.updateMany({ where: { id: ctx.user.id, OR: [{ redshiftVersion: null }, { NOT: { redshiftVersion } }] }, data: { redshiftVersion } });
  // As receitas (21/12/2026); o agente de antes não manda: só o Redshift.
  const wants = recipes === undefined ? undefined : { recipes, ...(probeScenes === undefined ? {} : { probeScenes }) };
  return { task: await claimTask(ctx, slot, lane, skipJobs, upscale, wants), update: false };
}

export async function heartbeat(ctx: AgentCtx, input: unknown): Promise<HeartbeatResponse> {
  const reply = await heartbeatTask(ctx, parseInput(HeartbeatRequest, input));
  return reply.stop ? reply : { ...reply, update: await updateRequested(ctx) };
}

/**
 * O estado da máquina (marco 9): grava o que veio (o log pedido, o "Clean cache" atendido) e devolve o
 * que o admin pediu. Conta como contato, como o sinal de vida.
 */
export async function status(ctx: AgentCtx, input: unknown): Promise<StatusResponse> {
  const data = parseInput(StatusRequest, input);
  const machine = await ctx.db.machine.findUniqueOrThrow({
    where: { id: ctx.user.id },
    select: { updateRequestedAt: true, restartRequestedAt: true, cleanRequestedAt: true, logRequestedAt: true },
  });
  const cleaned = data.cleaned ?? null;
  const cleanDone = cleaned !== null && machine.cleanRequestedAt !== null && new Date(cleaned.requestedAt).getTime() === machine.cleanRequestedAt.getTime();
  const logSent = data.log !== undefined && data.log !== null;
  await ctx.db.machine.update({
    where: { id: ctx.user.id },
    data: {
      telemetry: data.telemetry as unknown as Prisma.InputJsonValue,
      telemetryAt: ctx.now,
      lastSeenAt: ctx.now,
      ...(logSent ? { logTail: data.log, logAt: ctx.now, logRequestedAt: null } : {}),
      ...(cleanDone ? { cleanRequestedAt: null, cleanedAt: ctx.now, cleanedBytes: BigInt(Math.round(cleaned.freedBytes)) } : {}),
    },
  });
  // A máquina da nuvem que devolveu a licença (marco 11): o worker apaga a VM.
  const released = data.released ?? null;
  if (released !== null) await licenseReleased(ctx, released);
  return {
    update: machine.updateRequestedAt !== null,
    restart: machine.restartRequestedAt !== null,
    clean: cleanDone || machine.cleanRequestedAt === null ? null : machine.cleanRequestedAt.toISOString(),
    sendLog: !logSent && machine.logRequestedAt !== null,
    release: released === null && (await releaseRequested(ctx)),
  };
}

/** O admin pediu "Update agent" para esta máquina e ela ainda não reiniciou (marco 8). */
async function updateRequested(ctx: AgentCtx): Promise<boolean> {
  const machine = await ctx.db.machine.findUnique({ where: { id: ctx.user.id }, select: { updateRequestedAt: true } });
  return machine?.updateRequestedAt !== null && machine?.updateRequestedAt !== undefined;
}

export async function complete(ctx: AgentCtx, taskId: unknown, input: unknown): Promise<CompleteResponse> {
  const data = parseInput(CompleteRequest, input);
  await completeTask(ctx, parseInput(TaskIdParam, taskId), data);
  // A versão do Redshift que o render escreveu (13/11/2026): a máquina passa a ser dessa versão.
  const redshiftVersion = data.timings?.redshiftVersion;
  if (typeof redshiftVersion === 'string') await ctx.db.machine.updateMany({ where: { id: ctx.user.id, OR: [{ redshiftVersion: null }, { NOT: { redshiftVersion } }] }, data: { redshiftVersion } });
  return { ok: true };
}

export async function fail(ctx: AgentCtx, taskId: unknown, input: unknown): Promise<FailResponse> {
  const { final } = await failTask(ctx, parseInput(TaskIdParam, taskId), parseInput(FailRequest, input));
  return { ok: true, final };
}

/**
 * O agente devolve a tarefa — vai parar, (0.12.0) a cena não coube no disco, ou (09/11/2026) o render
 * falhou pela máquina: ela volta para a fila como LOST (não conta falha).
 */
export async function release(ctx: AgentCtx, taskId: unknown, input: unknown): Promise<ReleaseResponse> {
  const { reason, detail } = parseInput(ReleaseRequest, input);
  await releaseTask(ctx, parseInput(TaskIdParam, taskId), reason === 'stopping' ? {} : { cause: reason, detail: detail ?? null });
  return { ok: true };
}

/** A máquina cedeu no fim de um frame para um job urgente (marco 5): os frames feitos ficam, o resto volta. */
export async function yieldTo(ctx: AgentCtx, taskId: unknown, input: unknown): Promise<YieldResponse> {
  return yieldTask(ctx, parseInput(TaskIdParam, taskId), parseInput(YieldRequest, input));
}

/** Um frame terminou e já está no R2 (os frames ao vivo, 0.7.0): registra os arquivos e conta o frame. */
export async function frame(ctx: AgentCtx, taskId: unknown, input: unknown): Promise<FrameResponse> {
  return saveFrame(ctx, parseInput(TaskIdParam, taskId), parseInput(FrameRequest, input));
}

/** Os links (PUT) para subir as saídas da tarefa que a máquina segura (marco 4). */
export async function uploadUrls(ctx: AgentCtx, taskId: unknown, input: unknown): Promise<UploadUrlsResponse> {
  return signTaskOutputs(ctx, parseInput(TaskIdParam, taskId), parseInput(UploadUrlsRequest, input).files);
}

// ─────────────────────────────── Os testes de receita (21/12/2026) ───────────────────────────────

/** `POST /api/agent/tests/claim`: o teste de receita que o admin mandou para esta máquina, ou `null`. */
export async function testClaim(ctx: AgentCtx): Promise<TestClaimResponse> {
  return { test: await claimRecipeTest(ctx) };
}

/** `POST /api/agent/tests/:id/complete`: o resultado do teste que a máquina segura (senão 409). */
export async function testComplete(ctx: AgentCtx, testId: unknown, input: unknown): Promise<TestCompleteResponse> {
  await completeRecipeTest(ctx, testId, parseInput(TestCompleteRequest, input));
  return { ok: true };
}

/** `POST /api/agent/tests/:id/preview-url`: o link (PUT) para subir o frame do teste (a miniatura). */
export async function testPreviewUrl(ctx: AgentCtx, testId: unknown, input: unknown): Promise<TestPreviewUrlResponse> {
  return signRecipeTestPreview(ctx, testId, input);
}
