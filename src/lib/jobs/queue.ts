/**
 * A FILA — o ciclo de vida de uma tarefa, do lado do servidor. O desenho é o da fila de outro app nosso
 * (`src/lib/jobs/queue.ts` de lá): dentro do próprio Postgres, com `FOR UPDATE SKIP LOCKED`.
 *
 *   QUEUED ──claim──▶ RUNNING ──complete──▶ DONE
 *     ▲                  │
 *     ├──── fail ────────┤  (a 3ª falha de verdade: FAILED)
 *     ├──── lost ────────┤  (sem sinal de vida pelo aluguel; a máquina pediu outra segurando esta;
 *     │                  │   ou o agente a devolveu antes de parar — `release`)
 *     ├──── yield ───────┘  (cedeu para um job urgente: os frames feitos ficam DONE, e o resto
 *     │                      volta como uma tarefa nova — marco 5)
 *     └──── retry ◀── FAILED                       cancel: QUEUED/RUNNING ──▶ CANCELED
 *
 * OS FRAMES AO VIVO (0.7.0): enquanto a tarefa roda, o agente registra cada frame que termina
 * (`saveFrame`, a rota `tasks/:id/frames`), com os arquivos já no R2 — os PRIMEIROS da tarefa, em
 * ordem (`Task.framesSaved`). O frame registrado foi renderizado e subiu de verdade, então ele NUNCA
 * é renderizado de novo: a tarefa que sai de RUNNING sem terminar (falha, aluguel vencido, agente
 * que reiniciou, `release`) é CORTADA nele, com o mesmo corte do `yield` (`splitTask`) — os
 * registrados ficam numa tarefa DONE, e só o resto volta para a fila (na falha, com a falha contada;
 * na terceira, o resto fica FAILED). Todos registrados: a tarefa fica DONE. Nenhum: ela volta
 * inteira, como antes. Cancelar não corta (o job acabou; os arquivos que subiram ficam na faixa). O
 * `complete` e o `yield` trocam pelo nome os arquivos já registrados, sem duplicar, e os contadores
 * continuam RECONTADOS das tarefas: nada é somado duas vezes.
 *
 * OS DOIS LADOS DA MÁQUINA (marco 5): ela segura no máximo uma tarefa no lado de render (probe ou
 * render, com o probe na frente) e uma no lado de probe (só probe, ao lado de um render). O lado
 * vai na tentativa (`TaskAttempt.slot`); pedir de um lado segurando uma tarefa nesse lado é o agente
 * que reiniciou. E no máximo UM probe por máquina: com um probe no lado de probe, o lado de render
 * só pega render.
 *
 * AS PISTAS (0.8.0): o lado de render pode ter várias pistas (`Machine.renderLanes`, do `hello`), cada
 * uma um `Commandline` com a parte dela das GPUs, e a máquina segura até uma tarefa por pista. O
 * `claim` diz a pista (`TaskAttempt.lane`); pedir numa pista segurando uma tarefa NELA é o agente que
 * reiniciou (a antiga volta, cortada nos frames registrados), e as tarefas das outras pistas seguem.
 * Com um probe rodando em qualquer pista ou lado, nenhum outro probe sai para a máquina. O agente de
 * antes é a pista 0 de uma máquina de uma pista.
 *
 * O ALUGUEL (lease): quem pega a tarefa ganha 3 min; cada sinal de vida (15 s) renova. Sem sinal
 * pelo aluguel, o worker devolve a tarefa para a fila como LOST — que NÃO conta como falha: foi a
 * máquina que sumiu (luz, rede), não a cena. Falha de verdade é o agente dizendo que falhou.
 *
 * A ORDEM DAS TRAVAS, em toda transação daqui e de `commands.ts`: primeiro as TAREFAS, depois o
 * JOB (`lockJob`), e nada depois dele. O job é travado com `FOR NO KEY UPDATE` (0.8.1), que não briga
 * com a trava fraca que a chave estrangeira pega quando alguém grava um arquivo, um evento ou uma
 * tarefa dele — por isso ele pode ser travado no FIM da transação, depois de gravar o resto. A
 * MÁQUINA não entra em transação da fila: o último contato é gravado depois do `COMMIT`
 * (`touchMachine`). O pouco que sobra de deadlock, `runInTx` repete.
 *
 * A QUEDA DE 13/10/2026 (0.8.1): com 4 pistas no mesmo job, TODA escrita do agente (cada sinal de
 * vida, cada frame ao vivo, cada fim, cada pedido de tarefa) travava a linha do job logo no começo e
 * a segurava por umas dez idas ao banco (os arquivos, a tentativa, a recontagem em quatro consultas,
 * a máquina) — e a linha da máquina no fim. As quatro pistas faziam fila numa linha só, cada uma
 * segurando uma conexão do pool enquanto esperava. Agora:
 *   - o SINAL DE VIDA nunca espera o job: renova o aluguel na tarefa e, só quando o progresso muda E o
 *     job está livre naquela hora (`tryLockJobRow`, sem esperar), soma a diferença no job;
 *   - o FRAME AO VIVO grava os arquivos e a tarefa e também só SOMA o frame no job, no fim;
 *   - o FIM e o PEDIDO DE TAREFA travam o job no fim, só para recontar (uma consulta) e gravar;
 *   - o corte (o `yield`, a falha, o aluguel vencido, o reinício) continua travando o job logo
 *     depois da tarefa: o índice da tarefa nova (`splitTask`) sai do maior índice do job, e duas
 *     tarefas cortadas ao mesmo tempo não podem ganhar o mesmo. São os caminhos raros.
 *
 * OS CONTADORES do job (`tasksTotal`, `tasksDone`, `tasksFailed`, `framesDone`) são RECONTADOS
 * (`recountJob`, uma consulta só) com o job travado em toda mudança de STATUS de tarefa — recontar, e
 * não somar, é o que impede que dois fins de tarefa simultâneos percam um ao outro. O PROGRESSO de uma
 * tarefa que roda (os frames do sinal de vida e do frame ao vivo) é SOMADO: a diferença é lida com a
 * tarefa travada, e a soma (`framesDone = framesDone + d`) espera quem reconta, e vice-versa — a
 * conta continua exata, e a recontagem seguinte confere tudo de novo.
 *
 * O `ctx.now` manda no relógio, como em todo o domínio: o teste congela o tempo.
 */

import type { AgentCtx } from '@/lib/agent/context';
import {
  LOG_TAIL_BYTES,
  OUTPUT_URL_SECONDS,
  SCENE_URL_SECONDS,
  type ClaimedTask,
  type ClaimSlot,
  type CompleteRequest,
  type FailRequest,
  type HeartbeatResponse,
  type OutputFileReport,
  type FrameRequest,
  type FrameTiming,
  type FrameResponse,
  type ProbeResult,
  type UploadUrlsRequest,
  type UploadUrlsResponse,
  type YieldRequest,
  type YieldResponse,
} from '@/lib/agent/protocol';
import { runInTx, type TxOptions } from '@/lib/command';
import type { Ctx } from '@/lib/ctx';
import {
  addJobFrames,
  claimNextTaskRow,
  lastMachineContact,
  lockHeldTask,
  lockHeldTaskRow,
  lockJobRow,
  lockRunningTaskSkipLocked,
  readJobTally,
  touchMachineRow,
  tryLockJobRow,
  type ClaimedTaskRow,
  type JobTallyRow,
} from '@/lib/db/queue-sql';
import type { JobStatus, Prisma, TaskKind, TaskSlot } from '@/lib/db/types';
import { queueDeliveryOnDone } from '@/lib/delivery/enqueue';
import { ConflictError, NotFoundError, ValidationError } from '@/lib/errors';
import { formatFrames } from '@/lib/frames';
import { frameKey, outputContentType, SCENES_PREFIX } from '@/lib/storage/keys';

import { DEFAULT_RECIPE, recipeOff, recipeText } from '@/lib/recipes/store';
import { recordEvent } from './events';
import { plural } from './labels';
import { currentFrameWarning, framesWithCount } from './draft-rules';
import { blockingMessage, currentFrameOnly, framesFromProbe, summarizeProbe } from './probe';
import { isClaimable, MAX_FAILURES, settleJob, tallyTotal, type RenderTally } from './status';
import { frameRangeLabel, planRenderTasks } from './tasks';
import { createRenderUpscaleTasks, upscaleOfTask, type ClaimedUpscale } from './upscale';

/**
 * As transações da fila: espera uma conexão por até 10 s e dura até 20 s (o fim com os arquivos). O
 * pool desiste antes (5 s, `src/lib/db/adapter.ts`), e nenhuma instrução espera trava mais que 5 s.
 */
export const QUEUE_TX: TxOptions = Object.freeze({ maxWait: 10_000, timeout: 20_000 });

/** `QUEUE_TX` com o nome da transação no log das lentas (`src/lib/command.ts`). */
function queueTx(label: string): TxOptions {
  return { ...QUEUE_TX, label };
}

// ─────────────────────────────── Travas e contas ───────────────────────────────

/** Trava o job (depois das tarefas, nunca antes) e devolve o status dele. */
export async function lockJob(ctx: Ctx, jobId: string): Promise<JobStatus> {
  const status = await lockJobRow(ctx.db, jobId);
  if (status === null) throw new NotFoundError('Job', jobId);
  return status;
}

/** As tarefas de render do job, contadas por status (o job já está travado por quem chama). */
export async function tallyJob(ctx: Ctx, jobId: string): Promise<RenderTally> {
  const row = await readJobTally(ctx.db, jobId);
  if (row === null) throw new NotFoundError('Job', jobId);
  return tallyOf(row);
}

/**
 * A conta do job: as tarefas de render e as de upscale (marco 10) juntas — o job com upscale só fica
 * DONE depois dele. Os frames feitos são os do render; no job avulso de upscale, as imagens aumentadas.
 */
function tallyOf(row: JobTallyRow): RenderTally {
  // Só a feita e a que roda têm progresso: as outras voltaram para zero ao sair de RUNNING.
  return {
    queued: row.queued + row.upQueued,
    running: row.running + row.upRunning,
    done: row.done + row.upDone,
    failed: row.failed + row.upFailed,
    canceled: row.canceled + row.upCanceled,
    framesDone: row.kind === 'UPSCALE' ? row.upFrames : row.frames,
  };
}

/**
 * O job de render com upscale acabou de terminar o último bloco, e as tarefas de upscale ainda não
 * existem (marco 10): todas as de render feitas, nenhuma de upscale, e o job ainda andando.
 */
function needsUpscaleTasks(row: JobTallyRow): boolean {
  if (row.kind !== 'RENDER' || row.upscale === null) return false;
  if (row.status !== 'QUEUED' && row.status !== 'RENDERING' && row.status !== 'PAUSED') return false;
  const upscales = row.upQueued + row.upRunning + row.upDone + row.upFailed + row.upCanceled;
  return upscales === 0 && row.done > 0 && row.queued + row.running + row.failed + row.canceled === 0;
}

const STATUS_EVENT: Partial<Record<JobStatus, 'job.started' | 'job.done' | 'job.failed'>> = {
  RENDERING: 'job.started',
  DONE: 'job.done',
  FAILED: 'job.failed',
};

function statusMessage(status: JobStatus, tally: RenderTally, row: Pick<JobTallyRow, 'probeFailed'>): string {
  if (status === 'RENDERING') return 'Started rendering.';
  if (status === 'DONE') return `Done: ${plural(tally.done, 'task')} rendered.`;
  if (row.probeFailed) return "Couldn't read the scene.";
  return `Finished with ${plural(tally.failed, 'failed task')}.`;
}

function sameTime(a: Date | null, b: Date | null): boolean {
  return (a?.getTime() ?? null) === (b?.getTime() ?? null);
}

/**
 * Reconta as tarefas de render e assenta o job (`settleJob`). O job JÁ está travado por quem
 * chama: é isso que faz a conta ver o que as outras transações já gravaram. Uma consulta lê o job e
 * conta as tarefas (`readJobTally`); o job só é gravado se algo mudou. O job que fica DONE aqui pede
 * a entrega no Drive (`queueDeliveryOnDone`, 0.9.0).
 */
export async function recountJob(ctx: Ctx, jobId: string): Promise<JobStatus> {
  let row = await readJobTally(ctx.db, jobId);
  if (row === null) throw new NotFoundError('Job', jobId);
  // Marco 10: o último bloco do render terminou num job com upscale — as tarefas de upscale nascem
  // agora, na mesma transação, e o job segue andando em vez de ficar DONE.
  if (needsUpscaleTasks(row) && (await createRenderUpscaleTasks(ctx, jobId, row.upscale as number)) > 0) {
    row = await readJobTally(ctx.db, jobId);
    if (row === null) throw new NotFoundError('Job', jobId);
  }
  const tally = tallyOf(row);
  const next = settleJob({ status: row.status, startedAt: row.startedAt, finishedAt: row.finishedAt }, tally, row.probeFailed, ctx.now);
  const total = tallyTotal(tally);
  const changed =
    row.tasksTotal !== total ||
    row.tasksDone !== tally.done ||
    row.tasksFailed !== tally.failed ||
    row.framesDone !== tally.framesDone ||
    next.status !== row.status ||
    !sameTime(next.startedAt, row.startedAt) ||
    !sameTime(next.finishedAt, row.finishedAt);
  if (changed) {
    await ctx.db.job.update({
      where: { id: jobId },
      data: { tasksTotal: total, tasksDone: tally.done, tasksFailed: tally.failed, framesDone: tally.framesDone, status: next.status, startedAt: next.startedAt, finishedAt: next.finishedAt },
    });
  }
  const kind = STATUS_EVENT[next.status];
  if (next.status !== row.status && kind !== undefined) {
    await recordEvent(ctx, { jobId, kind, message: statusMessage(next.status, tally, row) });
  }
  // 0.9.0: o job acabou de ficar DONE — a entrega no Drive entra na fila do worker (só a linha dela,
  // nesta transação; o zip e o upload são do worker, longe de qualquer trava).
  if (next.status === 'DONE' && row.status !== 'DONE') await queueDeliveryOnDone(ctx, jobId);
  return next.status;
}

/** Cria as tarefas de render do job (o job está travado). */
export async function createRenderTasks(ctx: Ctx, jobId: string, frames: readonly number[], chunkSize: number): Promise<number> {
  const plans = planRenderTasks(frames, chunkSize);
  await ctx.db.task.createMany({ data: plans.map((plan) => ({ jobId, kind: 'RENDER' as const, ...plan })) });
  return plans.length;
}

// ─────────────────────────────── Peças das mensagens ───────────────────────────────

interface TaskShape {
  readonly kind: TaskKind;
  readonly frameStart: number | null;
  readonly frameEnd: number | null;
  readonly frameStep: number | null;
}

/** `Frames 21-30`, `Upscale 21-30` (marco 10), ou `Reading the scene` no probe. */
export function taskName(task: TaskShape): string {
  if (task.kind === 'PROBE' || task.frameStart === null || task.frameEnd === null) return 'Reading the scene';
  if (task.kind === 'UPSCALE') return `Upscale ${frameRangeLabel(task.frameStart, task.frameEnd, task.frameStep ?? 1)}`;
  return framesName(task.frameStart, task.frameEnd, task.frameStep ?? 1);
}

/** `Frames 21-30`, `Frame 7`; `lower` para o meio da frase. */
function framesName(start: number, end: number, step: number, lower = false): string {
  const label = frameRangeLabel(start, end, step);
  const word = start === end ? 'Frame' : 'Frames';
  return `${lower ? word.toLowerCase() : word} ${label}`;
}

/**
 * O pedido de ceder (marco 5) só vale enquanto a tarefa roda: toda saída de RUNNING o apaga junto
 * (a tela deixa de mostrar "Yielding", e a conta do "making room" do job urgente cai).
 */
export const NOT_YIELDING = Object.freeze({ yieldRequestedAt: null, yieldForJobId: null });

/** A primeira linha do erro, curta, para a linha do tempo. O erro inteiro fica na tentativa. */
function errorHeadline(error: string): string {
  const line = error.split(/\r?\n/u).find((part) => part.trim() !== '')?.trim() ?? error.trim();
  return line.length > 200 ? `${line.slice(0, 199)}…` : line;
}

function notHeld(): ConflictError {
  return new ConflictError('TASK_NOT_HELD', 'This task is not running on this machine anymore.', {
    hint: 'Drop it and ask for a new task.',
  });
}

// ─────────────────────────────── O corte ───────────────────────────────

/** O que o corte lê da tarefa (o `select` do Prisma). */
const CUT_SELECT = {
  jobId: true,
  kind: true,
  frameStart: true,
  frameEnd: true,
  frameStep: true,
  frameCount: true,
  framesSaved: true,
  failures: true,
  lastError: true,
} as const;

interface CutTask extends TaskShape {
  readonly jobId: string;
  readonly frameCount: number;
  readonly framesSaved: number;
}

/** Os frames `start, start+step…` — `count` deles. O último. */
function lastFrameOf(start: number, step: number, count: number): number {
  return start + (count - 1) * step;
}

/** Os frames que o agente já registrou nesta tarefa (os frames ao vivo, 0.7.0); 0 no probe. */
function savedFrames(task: CutTask): number {
  if (task.kind !== 'RENDER' || task.frameStart === null || task.frameEnd === null) return 0;
  return Math.min(Math.max(task.framesSaved, 0), task.frameCount);
}

interface FrameSpan {
  readonly start: number;
  readonly end: number;
  readonly step: number;
}

/**
 * O CORTE (o `yield` do marco 5; desde a 0.7.0, também a falha e a máquina que sumiu depois de
 * registrar frames): a tarefa fica DONE só com os `kept` primeiros frames, e o RESTO nasce como uma
 * tarefa nova, com o maior índice do job + 1 (a fila e a grade ordenam pelo primeiro frame), as
 * falhas e o último erro que vierem — e, na terceira falha (`final`), já FAILED. Quem chama fecha a
 * tentativa e grava o evento. Só para `0 < kept < frameCount`, numa tarefa de render.
 */
async function splitTask(
  tx: Ctx,
  taskId: string,
  task: CutTask,
  kept: number,
  rest: { readonly failures: number; readonly lastError: string | null; readonly final: boolean },
): Promise<{ readonly saved: FrameSpan; readonly rest: FrameSpan & { readonly id: string } }> {
  const start = task.frameStart ?? 0;
  const step = task.frameStep ?? 1;
  const keptEnd = lastFrameOf(start, step, kept);
  const end = task.frameEnd ?? keptEnd;
  const last = await tx.db.task.aggregate({ where: { jobId: task.jobId }, _max: { index: true } });
  const created = await tx.db.task.create({
    data: {
      jobId: task.jobId,
      kind: 'RENDER',
      index: (last._max.index ?? 0) + 1,
      frameStart: keptEnd + step,
      frameEnd: end,
      frameStep: step,
      frameCount: task.frameCount - kept,
      failures: rest.failures,
      lastError: rest.lastError,
      ...(rest.final ? { status: 'FAILED' as const, finishedAt: tx.now } : {}),
      createdAt: tx.now,
    },
    select: { id: true },
  });
  await tx.db.task.update({
    where: { id: taskId },
    data: { status: 'DONE', frameEnd: keptEnd, frameCount: kept, framesDone: kept, framesSaved: kept, lastError: null, machineId: null, leaseUntil: null, finishedAt: tx.now, ...NOT_YIELDING },
  });
  return { saved: { start, end: keptEnd, step }, rest: { id: created.id, start: keptEnd + step, end, step } };
}

/** Todos os frames já registrados: a tarefa fica DONE inteira, mesmo sem o `complete`. */
async function finishWhole(tx: Ctx, taskId: string, frameCount: number): Promise<void> {
  await tx.db.task.update({
    where: { id: taskId },
    data: { status: 'DONE', machineId: null, leaseUntil: null, framesDone: frameCount, framesSaved: frameCount, lastError: null, finishedAt: tx.now, ...NOT_YIELDING },
  });
}

/** `Frames 1-10 were all saved`, `Frame 7 was saved`. */
function savedWhole(task: CutTask): string {
  return `${taskName(task)} ${task.frameCount === 1 ? 'was' : 'were all'} saved`;
}

function leaseUntil(ctx: AgentCtx): Date {
  return new Date(ctx.now.getTime() + ctx.timing.leaseSeconds * 1000);
}

/** De quanto em quanto tempo, no máximo, o último contato de uma máquina é gravado. */
export const MACHINE_TOUCH_SECONDS = 5;

/**
 * O último contato da máquina, DEPOIS do `COMMIT` e fora da transação (0.8.1): a linha da máquina
 * não fica travada por nenhuma transação da fila. No máximo uma escrita a cada
 * `MACHINE_TOUCH_SECONDS` (o `lastJobId` novo grava sempre). Contato que não grava não derruba o
 * pedido: ele só alimenta o "Offline" da tela e o silêncio geral do worker (`silence.ts`).
 */
async function touchMachine(ctx: AgentCtx, lastJobId?: string): Promise<void> {
  await touchMachineRow(ctx.db, ctx.user.id, ctx.now, MACHINE_TOUCH_SECONDS, lastJobId).catch((error: unknown) => {
    console.error(JSON.stringify({ ts: new Date().toISOString(), level: 'warn', svc: 'queue', msg: 'could not record the machine contact', machineId: ctx.user.id, error: error instanceof Error ? error.message : String(error) }));
  });
}

// ─────────────────────────────── Devolver para a fila ───────────────────────────────

/**
 * Por que a tarefa voltou: o aluguel venceu (o worker), a máquina pediu outra segurando esta (o
 * agente reiniciou), o agente a devolveu antes de parar (`release`), ou (0.12.0) a cena não coube no
 * disco da máquina (`release` com `no-space`).
 */
export type RequeueCause = 'lease' | 'restarted' | 'released' | 'no-space' | 'node-error' | 'no-license';

const REQUEUE_REASON: Record<RequeueCause, string> = {
  lease: 'stopped responding',
  restarted: 'restarted',
  released: 'stopped its agent',
  'no-space': 'has no disk space for this scene',
  'node-error': 'had a machine error',
  'no-license': 'has no Maxon license',
};

/**
 * Devolve uma tarefa RUNNING para a fila como LOST. Não conta falha, zera o progresso (a tarefa
 * vai ser renderizada de novo, inteira) e grava na linha do tempo quem sumiu. Com frames já
 * registrados ao vivo (0.7.0), ela é CORTADA neles: eles ficam DONE e só o resto volta (todos
 * registrados: a tarefa fica DONE).
 *
 * Pelo aluguel (o worker), a trava PULA a tarefa que outra transação segura — um sinal de vida
 * chegando agora prova que a máquina está viva — e o vencimento é conferido de novo, já travado.
 */
export async function requeueTask(ctx: Ctx, taskId: string, cause: RequeueCause, holder?: string, detail?: string | null): Promise<boolean> {
  return runInTx(
    ctx,
    async (tx) => {
      const locked = cause === 'lease' ? await lockRunningTaskSkipLocked(tx.db, taskId) : await lockHeldTask(tx.db, taskId, holder ?? '');
      if (!locked) return false;
      const task = await tx.db.task.findUniqueOrThrow({
        where: { id: taskId },
        select: { ...CUT_SELECT, leaseUntil: true, machineId: true, machine: { select: { name: true } } },
      });
      if (cause === 'lease' && (task.leaseUntil === null || task.leaseUntil.getTime() >= tx.now.getTime())) return false;
      await lockJob(tx, task.jobId);
      const who = task.machine?.name ?? 'The machine';
      const why = `${who} ${REQUEUE_REASON[cause]}${detail ? ` (${detail})` : ''}`;
      // Os frames que o agente já registrou (0.7.0) ficam: só o resto volta para a fila.
      const kept = savedFrames(task);
      await tx.db.taskAttempt.updateMany({
        where: { taskId, outcome: 'RUNNING' },
        data: { outcome: 'LOST', lostCause: cause, finishedAt: tx.now, ...(detail ? { error: detail.slice(0, 4000) } : {}), ...(kept > 0 ? { framesDone: kept } : {}) },
      });
      let message = `${taskName(task)} went back to the queue: ${why}.`;
      let data: Prisma.InputJsonValue | undefined;
      if (kept === 0) {
        await tx.db.task.update({ where: { id: taskId }, data: { status: 'QUEUED', machineId: null, leaseUntil: null, framesDone: 0, framesSaved: 0, ...NOT_YIELDING } });
      } else if (kept === task.frameCount) {
        await finishWhole(tx, taskId, task.frameCount);
        message = `${savedWhole(task)} before ${why}; the task is done.`;
        data = { taskId, kept };
      } else {
        const { saved, rest } = await splitTask(tx, taskId, task, kept, { failures: task.failures, lastError: task.lastError, final: false });
        message = `${framesName(saved.start, saved.end, saved.step)} saved on ${who}; ${framesName(rest.start, rest.end, rest.step, true)} went back to the queue: ${why}.`;
        data = { taskId, restTaskId: rest.id, kept, requeued: task.frameCount - kept };
      }
      await recordEvent(tx, { jobId: task.jobId, kind: 'task.lost', machineId: task.machineId, message, ...(data === undefined ? {} : { data }) });
      await recountJob(tx, task.jobId);
      return true;
    },
    queueTx(`requeue.${cause}`),
  );
}

/**
 * O worker: devolve para a fila toda tarefa com o aluguel vencido. Uma transação por tarefa —
 * uma máquina que sumiu com três jobs não segura os três de uma vez.
 */
export async function reclaimLostTasks(ctx: Ctx, limit = 200): Promise<number> {
  return (await reclaimExpiredLeases(ctx, () => false, limit)).requeued;
}

/** O que a volta do worker fez com os aluguéis vencidos. */
export interface ReclaimResult {
  /** Voltaram para a fila (LOST). */
  readonly requeued: number;
  /** Venceram, mas esperam: o silêncio geral pode explicar o calado delas (`silence.ts`). */
  readonly held: number;
}

/**
 * `reclaimLostTasks` com a espera do silêncio geral (0.8.1): a tarefa cujo aluguel venceu e que
 * `hold(leaseUntil)` segura fica como está, rodando — o sinal de vida dela ainda pode chegar.
 */
export async function reclaimExpiredLeases(ctx: Ctx, hold: (leaseUntil: Date) => boolean, limit = 200): Promise<ReclaimResult> {
  const expired = await ctx.db.task.findMany({
    where: { status: 'RUNNING', leaseUntil: { lt: ctx.now } },
    orderBy: { leaseUntil: 'asc' },
    select: { id: true, leaseUntil: true },
    take: limit,
  });
  let requeued = 0;
  let held = 0;
  for (const task of expired) {
    if (task.leaseUntil !== null && hold(task.leaseUntil)) held += 1;
    else if (await requeueTask(ctx, task.id, 'lease')) requeued += 1;
  }
  return { requeued, held };
}

/** O último contato de qualquer máquina com o servidor (o sinal do silêncio geral, `silence.ts`). */
export async function lastAgentContact(ctx: Ctx): Promise<Date | null> {
  return lastMachineContact(ctx.db);
}

/**
 * O agente vai parar (Ctrl-C, o serviço desligando) e devolve a tarefa que segura: ela volta para a
 * fila como LOST na hora, sem esperar o aluguel vencer, e sem contar falha. A tarefa que não é mais
 * desta máquina (cancelada, devolvida, de outra): 409, e nada muda.
 *
 * `no-space` (0.12.0): a cena não coube no disco da máquina; a frase do agente ("needs 28.4 GB, 8.1 GB
 * free") vai para a linha do tempo. O agente pula o job por um tempo (`skipJobs` no `claim`).
 *
 * `node-error` (09/11/2026): o render falhou pela máquina (o driver, a memória da placa), e não pela
 * cena. A frase vai para a linha do tempo.
 */
export async function releaseTask(ctx: AgentCtx, taskId: string, options: { readonly cause?: 'no-space' | 'node-error' | 'no-license'; readonly detail?: string | null } = {}): Promise<void> {
  if (options.cause === 'node-error') {
    const limit = await nodeErrorLimit(ctx, taskId);
    if (limit !== null) {
      const said = options.detail ? `: ${options.detail}` : '';
      await failTask(ctx, taskId, { error: `Machine error ${limit.tries} times in a row, on ${limit.machines} machine${limit.machines === 1 ? '' : 's'}, so it counts as a failure${said}`, logTail: null, framesDone: 0 });
      return;
    }
  }
  if (!(await requeueTask(ctx, taskId, options.cause ?? 'released', ctx.user.id, options.detail ?? null))) throw notHeld();
}

/**
 * O limite de "node error" (28/11/2026): o "node error" é a máquina, e não
 * conta falha. Mas a tarefa que dá "node error" em toda máquina é a cena, e voltava para a fila sem fim.
 * Na `NODE_ERROR_LIMIT`ª seguida da mesma tarefa (esta incluída), com pelo menos `NODE_ERROR_MACHINES`
 * máquinas entre elas, ela conta falha como as outras. Uma máquina só, com a placa ruim, não condena a
 * cena — até `NODE_ERROR_ALONE` seguidas: a farm com uma máquina só também não roda sem fim.
 * Qualquer outra tentativa no meio (feita, falha, sumida, cedida) zera a conta. Cada falha contada é uma
 * das `MAX_FAILURES` da tarefa.
 */
export const NODE_ERROR_LIMIT = 3;
export const NODE_ERROR_MACHINES = 2;
export const NODE_ERROR_ALONE = 6;

async function nodeErrorLimit(ctx: AgentCtx, taskId: string): Promise<{ readonly tries: number; readonly machines: number } | null> {
  const before = await ctx.db.taskAttempt.findMany({
    where: { taskId, outcome: { not: 'RUNNING' } },
    orderBy: { startedAt: 'desc' },
    take: 20,
    select: { outcome: true, lostCause: true, machineId: true },
  });
  const machines = new Set<string>([ctx.user.id]);
  let tries = 1;
  for (const attempt of before) {
    if (attempt.outcome !== 'LOST' || attempt.lostCause !== 'node-error') break;
    tries += 1;
    machines.add(attempt.machineId);
  }
  const reached = (tries >= NODE_ERROR_LIMIT && machines.size >= NODE_ERROR_MACHINES) || tries >= NODE_ERROR_ALONE;
  return reached ? { tries, machines: machines.size } : null;
}

// ─────────────────────────────── Pegar tarefa ───────────────────────────────

/** O job mudou entre escolher a tarefa e travá-lo (pausou, cancelou): desfaz e escolhe de novo. */
class StaleClaim extends Error {}

const CLAIM_TRIES = 5;

type ClaimJob = {
  readonly id: string;
  readonly number: number;
  readonly name: string;
  readonly sceneFile: string;
  readonly sceneKey: string | null;
  readonly sceneBytes: bigint | null;
  readonly sceneHash: string | null;
  readonly take: string | null;
  readonly takeInName: boolean;
  readonly c4dVersion: string | null;
  readonly recipeId: string;
  readonly recipeVersion: number;
};

function toClaimedTask(row: ClaimedTaskRow, job: ClaimJob, upscale: ClaimedUpscale | null, recipeYaml: string | null): ClaimedTask {
  const frames =
    (row.kind === 'RENDER' || row.kind === 'UPSCALE') && row.frameStart !== null && row.frameEnd !== null
      ? { start: row.frameStart, end: row.frameEnd, step: row.frameStep ?? 1, count: row.frameCount }
      : null;
  return {
    id: row.id,
    kind: row.kind,
    index: row.index,
    attempt: row.attempts,
    frames,
    job: {
      id: job.id,
      number: job.number,
      name: job.name,
      scene: { file: job.sceneFile, key: job.sceneKey, bytes: job.sceneBytes === null ? null : Number(job.sceneBytes), hash: job.sceneHash, url: null },
      take: job.take,
      // O take no nome dos arquivos (os takes mandados juntos, 22/10/2026; gravado no job desde 28/11/2026,
      // para o "Render again" manter o nome).
      takeInName: job.takeInName && job.take !== null,
      c4dVersion: job.c4dVersion,
    },
    recipe: { id: job.recipeId, version: job.recipeVersion, yaml: recipeYaml },
    uploadOutputs: false,
    // Os links das entradas são assinados fora da transação (`withBucketLinks`).
    upscale: upscale === null ? null : { ...upscale, inputs: upscale.inputs.map((input) => ({ name: input.name, frame: input.frame, url: null })) },
  };
}

/** A chave é de uma cena no R2 (`cenas/…`), e não um `file:` de dev. */
export function isBucketSceneKey(key: string | null): key is string {
  return key !== null && key.startsWith(SCENES_PREFIX);
}

/**
 * O que só existe fora da transação: o link assinado da cena (GET, `SCENE_URL_SECONDS`) e se as
 * saídas sobem para o bucket. Assinar é conta local (HMAC), sem ir ao R2. Sem bucket, a cena do R2
 * vai sem link — e o agente falha a tarefa com a frase.
 */
async function withBucketLinks(ctx: AgentCtx, task: ClaimedTask, upscale: ClaimedUpscale | null): Promise<ClaimedTask> {
  const storage = ctx.storage;
  if (storage === undefined) return task;
  const key = task.job.scene.key;
  const url = isBucketSceneKey(key) ? await storage.signGet(key, { expiresIn: SCENE_URL_SECONDS }) : null;
  // Marco 10: as imagens do upscale de um job de render, cada uma com o link de leitura dela.
  const inputs =
    task.upscale === null || upscale === null
      ? null
      : await Promise.all(upscale.inputs.map(async (input) => ({ name: input.name, frame: input.frame, url: input.key === null ? null : await storage.signGet(input.key, { expiresIn: SCENE_URL_SECONDS }) })));
  return {
    ...task,
    job: { ...task.job, scene: { ...task.job.scene, url } },
    uploadOutputs: true,
    ...(task.upscale === null || inputs === null ? {} : { upscale: { ...task.upscale, inputs } }),
  };
}

const DB_SLOT: Readonly<Record<ClaimSlot, TaskSlot>> = { render: 'RENDER', probe: 'PROBE' };

/**
 * Uma tentativa de pegar tarefa, numa transação. A ordem (0.8.1): a tarefa (`claimNextTaskRow`, que a
 * trava), a tentativa, e o JOB POR ÚLTIMO — travado só para conferir que ele ainda entrega tarefa e
 * recontar. A máquina fica fora: quem chama grava o contato depois do `COMMIT`.
 */
/**
 * As placas de uma pista (marco 7, o pagamento do locador por hora de placa): as GPUs da máquina
 * divididas pelas pistas, como o agente divide (`agent/lanes.ts`, sem `gpuGroups`). Sem GPU conhecida: 1.
 */
export function laneGpus(machine: { readonly gpuCount: number | null; readonly renderLanes: number }): number {
  const gpus = machine.gpuCount ?? 0;
  return Math.max(1, Math.floor(gpus / Math.max(1, machine.renderLanes)));
}

/** A tarefa pega e, na de upscale, as chaves das imagens (os links saem fora da transação). */
interface ClaimedOnce {
  readonly task: ClaimedTask;
  readonly upscale: ClaimedUpscale | null;
}

/** O que o agente quer agora (21/12/2026): as receitas dos jobs cujos frames ele pega. */
export interface RecipeClaim {
  readonly recipes: readonly string[];
  /** As cenas que o lado de probe lê (etapa 5); sem: só o `.c4d`. */
  readonly probeScenes?: readonly string[];
}

const REDSHIFT_ONLY: RecipeClaim = Object.freeze({ recipes: [DEFAULT_RECIPE] });

/**
 * As receitas que a máquina pega (21/12/2026): não `OFF` na farm, e ligadas nela — pelo switch do admin
 * (`MachineRecipe`) ou, sem a linha, porque a receita é de todos (`EVERYONE`, o Redshift).
 */
async function machineRecipes(db: AgentCtx['db'], machineId: string): Promise<Set<string>> {
  const [recipes, switches] = await Promise.all([
    db.recipe.findMany({ select: { id: true, access: true } }),
    db.machineRecipe.findMany({ where: { machineId }, select: { recipeId: true, enabled: true } }),
  ]);
  const on = new Map(switches.map((row) => [row.recipeId, row.enabled]));
  return new Set(recipes.filter((recipe) => !recipeOff(recipe) && (on.get(recipe.id) ?? recipe.access === 'EVERYONE')).map((recipe) => recipe.id));
}

async function claimOnce(tx: AgentCtx, slot: ClaimSlot, lane: number, skipJobs: readonly string[], upscale: boolean, wants: RecipeClaim): Promise<ClaimedOnce | null> {
  const machine = await tx.db.machine.findUniqueOrThrow({
    where: { id: tx.user.id },
    select: { enabled: true, os: true, lastJobId: true, renderLanes: true, gpuCount: true, ownerId: true, companyAvailable: true, redshiftVersion: true },
  });
  // Cada receita com as três chaves (21/12/2026): o agente que roda (`wants`), a
  // máquina ligada para ela e a farm (`OFF`).
  const allowed = await machineRecipes(tx.db, tx.user.id);
  // Desligada pelo admin: não recebe tarefa nova (a que estava rodando já terminou ou foi devolvida).
  if (!machine.enabled) return null;
  // No máximo um probe por máquina, em qualquer lado ou pista: com um probe rodando, o lado de probe
  // não pega nada e as pistas de render só pegam render.
  const holdsProbe = (await tx.db.task.count({ where: { machineId: tx.user.id, status: 'RUNNING', kind: 'PROBE' } })) > 0;
  // No máximo uma tarefa por pista (0.8.0): a pista que pede já foi liberada em `claimTask`, então as
  // ocupadas são as outras — e nunca mais que as pistas que a máquina tem.
  const lanesFull =
    slot === 'render' &&
    (await tx.db.taskAttempt.count({ where: { machineId: tx.user.id, outcome: 'RUNNING', slot: 'RENDER', task: { status: 'RUNNING', machineId: tx.user.id } } })) >= machine.renderLanes;
  if ((slot === 'probe' && holdsProbe) || lanesFull) return null;
  const kinds = slot === 'probe' ? 'probe' : holdsProbe ? 'render' : 'any';
  const row = await claimNextTaskRow(tx.db, {
    machineId: tx.user.id,
    kinds,
    os: machine.os,
    lastJobId: machine.lastJobId,
    ownerId: machine.ownerId,
    companyAvailable: machine.companyAvailable,
    skipJobs,
    upscale,
    recipes: wants.recipes.filter((id) => allowed.has(id)),
    ...(wants.probeScenes === undefined ? {} : { probeScenes: wants.probeScenes }),
    redshiftVersion: machine.redshiftVersion,
    now: tx.now,
    leaseUntil: leaseUntil(tx),
  });
  if (row === null) return null;
  const job = await tx.db.job.findUniqueOrThrow({
    where: { id: row.jobId },
    select: {
      id: true,
      number: true,
      name: true,
      sceneFile: true,
      sceneKey: true,
      sceneBytes: true,
      sceneHash: true,
      take: true,
      takeInName: true,
      c4dVersion: true,
      kind: true,
      upscale: true,
      upscaleModel: true,
      upscaleInputs: true,
      recipeId: true,
      recipeVersion: true,
      redshiftVersion: true,
    },
  });
  const gpus = row.kind === 'RENDER' || row.kind === 'UPSCALE' ? laneGpus(machine) : 0;
  await tx.db.taskAttempt.create({
    data: { taskId: row.id, machineId: tx.user.id, slot: DB_SLOT[slot], lane: slot === 'render' ? lane : 0, gpus, startedAt: tx.now },
  });
  // O job por último: travado, ele ainda entrega esta tarefa? (Pausou ou cancelou no meio: desfaz tudo.)
  const jobStatus = await lockJob(tx, row.jobId);
  if (!isClaimable(row.kind, jobStatus)) throw new StaleClaim();
  // O primeiro frame de uma máquina de versão sabida prende o job nessa versão do Redshift (13/11/2026). Com
  // o job travado: duas máquinas de versões diferentes não prendem o mesmo job ao mesmo tempo.
  if (row.kind === 'RENDER' && job.recipeId === DEFAULT_RECIPE && machine.redshiftVersion !== null) {
    const pinned = await tx.db.job.updateMany({ where: { id: row.jobId, redshiftVersion: null }, data: { redshiftVersion: machine.redshiftVersion } });
    if (pinned.count === 0) {
      // Já tinha versão: a lida agora, com o job travado (a de cima pode ser de antes de outra máquina prender).
      const now = await tx.db.job.findUniqueOrThrow({ where: { id: row.jobId }, select: { redshiftVersion: true } });
      if (now.redshiftVersion !== machine.redshiftVersion) throw new StaleClaim();
    }
  }
  await recountJob(tx, row.jobId);
  const up = row.kind === 'UPSCALE' ? await upscaleOfTask(tx, row, job) : null;
  // A receita do job, na versão em que ele nasceu (21/12/2026): o agente renderiza com ela.
  return { task: toClaimedTask(row, job, up, await recipeText(tx.db, job.recipeId, job.recipeVersion)), upscale: up };
}

/**
 * A máquina pede tarefa, num dos dois lados (`slot`; o agente de antes não manda, e é `render`) e,
 * no de render, numa pista (`lane`, 0.8.0; o agente de antes é a pista 0). Uma tarefa por pista (e
 * uma no lado de probe) de cada vez: se ela ainda segura alguma NESTA pista, o agente reiniciou e
 * perdeu o que fazia — a antiga volta para a fila como LOST (cortada nos frames registrados) antes de
 * a nova sair. O mesmo vale para uma pista que a máquina não tem mais (o agente voltou com menos
 * pistas). As tarefas das outras pistas e do outro lado seguem (pedir probe segurando um render é o
 * normal). Pista que a máquina não disse no `hello`: 409 `LANE_NOT_OPEN`, e nada muda.
 *
 * `skipJobs` (0.12.0): os jobs cuja cena não coube no disco da máquina — nenhuma tarefa deles vem.
 *
 * `upscale` (marco 10): o agente sabe fazer upscale — o lado de render também pega tarefa UPSCALE.
 *
 * `wants` (21/12/2026): as receitas que o agente pega agora. Cada uma só vale na máquina ligada para ela, com a receita ligada na farm (`machineRecipes`).
 */
export async function claimTask(ctx: AgentCtx, slot: ClaimSlot = 'render', lane = 0, skipJobs: readonly string[] = [], upscale = false, wants: RecipeClaim = REDSHIFT_ONLY): Promise<ClaimedTask | null> {
  const { renderLanes } = await ctx.db.machine.findUniqueOrThrow({ where: { id: ctx.user.id }, select: { renderLanes: true } });
  if (slot === 'render' && lane >= renderLanes) {
    throw new ConflictError('LANE_NOT_OPEN', `This machine runs ${plural(renderLanes, 'render lane')} (from its hello); lane ${lane} is not one of them.`, {
      hint: 'Restart the agent: its hello says how many lanes it runs.',
    });
  }
  const sameLane = slot === 'render' ? { OR: [{ lane }, { lane: { gte: renderLanes } }] } : {};
  const held = await ctx.db.task.findMany({
    where: { machineId: ctx.user.id, status: 'RUNNING', history: { some: { machineId: ctx.user.id, outcome: 'RUNNING', slot: DB_SLOT[slot], ...sameLane } } },
    select: { id: true },
  });
  for (const task of held) await requeueTask(ctx, task.id, 'restarted', ctx.user.id);

  for (let attempt = 1; attempt <= CLAIM_TRIES; attempt += 1) {
    try {
      const claimed = await runInTx(ctx, (tx) => claimOnce(tx, slot, lane, skipJobs, upscale, wants), queueTx(`claim.${slot}`));
      // O "job da última tarefa" é o do lado de render: o probe ao lado não tira a preferência do job
      // que a máquina está renderizando (as duas cenas estão no cache, mas o render é o que continua).
      await touchMachine(ctx, claimed !== null && slot === 'render' ? claimed.task.job.id : undefined);
      return claimed === null ? null : await withBucketLinks(ctx, claimed.task, claimed.upscale);
    } catch (error) {
      if (!(error instanceof StaleClaim)) throw error;
    }
  }
  await touchMachine(ctx);
  return null;
}

// ─────────────────────────────── Sinal de vida ───────────────────────────────

/**
 * O sinal de vida: renova o aluguel e grava o progresso. A tarefa que não é mais desta máquina
 * (cancelada, devolvida para a fila, de outra máquina) responde `stop: true`, sem mudar nada nela.
 * A tarefa que o worker pediu para ceder (marco 5, `preempt.ts`) responde `yield: true`.
 */
export async function heartbeatTask(ctx: AgentCtx, input: { readonly taskId: string; readonly framesDone: number; readonly framePercent?: number | null | undefined }): Promise<HeartbeatResponse> {
  const reply = await runInTx(
    ctx,
    async (tx): Promise<HeartbeatResponse> => {
      // Só a TAREFA é travada (0.8.1): o sinal de vida que não traz frame novo nem encosta no job.
      const task = await lockHeldTaskRow(tx.db, input.taskId, tx.user.id);
      if (task === null) {
        const found = await tx.db.task.findUnique({ where: { id: input.taskId }, select: { status: true } });
        return { stop: true, reason: found?.status === 'CANCELED' ? 'canceled' : 'not-held' };
      }
      // Nunca abaixo dos frames já registrados (0.7.0): a contagem do disco pode chegar atrasada.
      const framesDone = Math.max(Math.min(input.framesDone, task.frameCount), task.framesSaved);
      // Progresso novo vai para o job SÓ se o job estiver livre agora (sem esperar): o job ocupado
      // não atrasa o aluguel. Sem o job, o progresso fica para o próximo sinal de vida — a tarefa e o
      // job andam juntos, ou nenhum dos dois (é o que mantém a soma exata).
      const progress = framesDone !== task.framesDone && (await tryLockJobRow(tx.db, task.jobId));
      // O percentual do frame que roda (15/10/2026), com a hora: a tela só o usa para o frame que já rodava.
      const percent = input.framePercent === undefined ? {} : { framePercent: input.framePercent === null ? null : Math.round(input.framePercent), framePercentAt: tx.now };
      await tx.db.task.update({ where: { id: task.id }, data: { leaseUntil: leaseUntil(tx), ...percent, ...(progress ? { framesDone } : {}) } });
      if (progress) {
        await tx.db.taskAttempt.updateMany({ where: { taskId: task.id, machineId: tx.user.id, outcome: 'RUNNING' }, data: { framesDone } });
        // O progresso SOMADO no job (o cabeçalho deste arquivo explica por que é exato).
        await addJobFrames(tx.db, task.jobId, framesDone - task.framesDone, tx.now);
      }
      // `update` (marco 8) vem de `src/lib/agent/api.ts`, depois da transação: é da máquina, não da tarefa.
      return { stop: false, leaseSeconds: tx.timing.leaseSeconds, yield: task.yieldRequestedAt !== null, update: false };
    },
    queueTx('heartbeat'),
  );
  await touchMachine(ctx);
  return reply;
}

// ─────────────────────────────── Terminou ───────────────────────────────

/**
 * O mesmo arquivo de novo (a tarefa renderizada outra vez) troca o anterior: único por (job, nome).
 * A chave do R2 que o agente manda tem que ser a deste nome neste job (`frames/job-12/<nome>`): o
 * agente não aponta um arquivo para fora da pasta do job.
 *
 * IDEMPOTENTE (0.7.0): o arquivo que já está registrado igual (a mesma tarefa, frame, tamanho e
 * chave — o frame ao vivo que o `complete` manda de novo) não é tocado, e guarda a hora em que
 * chegou (a faixa mostra os mais novos).
 */
async function saveOutputs(ctx: Ctx, jobId: string, jobNumber: number, taskId: string, files: readonly OutputFileReport[]): Promise<void> {
  if (files.length === 0) return;
  const byName = new Map<string, OutputFileReport>();
  for (const file of files) byName.set(file.name.replace(/\\/gu, '/'), file);
  const names = [...byName.keys()];
  for (const name of names) {
    const key = byName.get(name)?.key ?? null;
    if (key !== null && key !== frameKey(jobNumber, name)) {
      const message = `The key of ${name} is not the one Rende gave for it.`;
      throw new ValidationError(message, [{ path: 'files', message, code: 'wrong_key' }]);
    }
  }
  const existing = await ctx.db.outputFile.findMany({ where: { jobId, name: { in: names } }, select: { name: true, taskId: true, frame: true, bytes: true, key: true } });
  const same = new Set(
    existing
      .filter((row) => {
        const file = byName.get(row.name);
        return file !== undefined && row.taskId === taskId && row.frame === file.frame && row.bytes === BigInt(file.bytes) && row.key === file.key;
      })
      .map((row) => row.name),
  );
  const changed = names.filter((name) => !same.has(name));
  if (changed.length === 0) return;
  await ctx.db.outputFile.deleteMany({ where: { jobId, name: { in: changed } } });
  await ctx.db.outputFile.createMany({
    data: changed.map((name) => {
      const file = byName.get(name) as OutputFileReport;
      return { jobId, taskId, name, frame: file.frame, bytes: BigInt(file.bytes), key: file.key, createdAt: ctx.now };
    }),
  });
}

/** A frase do probe para a linha do tempo: `Read the scene: 1920 × 1080, frames 120-360.` */
function probeMessage(probe: ProbeResult, take: string | null): string {
  const summary = summarizeProbe(probe, take);
  if (summary === null) return 'Read the scene.';
  const parts = [summary.resolution, summary.sceneFrames === null ? null : `frames ${framesWithCount(summary.sceneFrames)}`];
  if (summary.missing !== null && summary.missing > 0) parts.push(plural(summary.missing, 'missing texture'));
  const said = parts.filter((part): part is string => part !== null);
  return said.length === 0 ? 'Read the scene.' : `Read the scene: ${said.join(', ')}.`;
}

/**
 * Grava o probe no job. Com "frames da cena", os frames nascem aqui; e, se o job já foi mandado,
 * as tarefas de render também — na mesma transação. Faixa ilegível é 422 (e nada muda): o agente
 * então falha a tarefa de probe com a frase.
 *
 * A linha do tempo diz a quantidade de frames, e avisa da cena em "Current Frame" (14/10/2026).
 */
async function recordProbe(tx: Ctx, jobId: string, probe: ProbeResult | undefined): Promise<void> {
  if (probe === undefined) {
    const message = 'A probe task completes with the probe result.';
    throw new ValidationError(message, [{ path: 'probe', message, code: 'required' }]);
  }
  const job = await tx.db.job.findUniqueOrThrow({ where: { id: jobId }, select: { framesFromScene: true, frameList: true, take: true, submittedAt: true, chunkSize: true } });
  // O JSON inteiro do probe, como veio (o `looseObject` guarda os campos que o servidor não lê).
  const data: Prisma.JobUpdateInput = { probe: probe as unknown as Prisma.InputJsonValue, probeAt: tx.now };
  const blocked = blockingMessage(probe);
  if (blocked !== null && job.submittedAt !== null) {
    await blockSubmittedJob(tx, jobId, data, blocked);
    return;
  }
  let tasks = 0;
  if (job.framesFromScene && job.frameList === null) {
    const frames = framesFromProbe(probe, job.take);
    data.frameList = formatFrames(frames);
    data.frameCount = frames.length;
    if (job.submittedAt !== null) tasks = await createRenderTasks(tx, jobId, frames, job.chunkSize);
  }
  await tx.db.job.update({ where: { id: jobId }, data });
  const current = job.framesFromScene ? currentFrameOnly(probe, job.take) : null;
  const message = `${probeMessage(probe, job.take)}${current === null ? '' : ` ${currentFrameWarning(current)}`}`;
  const said = blocked !== null ? `${message} ${blocked}` : tasks > 0 ? `${message} ${plural(tasks, 'task')} queued.` : message;
  await recordEvent(tx, { jobId, kind: 'probe.done', message: said });
}

/**
 * O job foi mandado antes do probe e a cena tem textura faltando em material padrão em uso: o
 * `Commandline` abortaria cada tarefa ("Asset missing"). O job fica FAILED na hora, com a frase, e
 * as tarefas de render na fila (as de frames digitados) são canceladas. Não há o que repetir: a cena
 * tem que voltar consertada.
 */
async function blockSubmittedJob(tx: Ctx, jobId: string, data: Prisma.JobUpdateInput, message: string): Promise<void> {
  await tx.db.task.updateMany({ where: { jobId, kind: 'RENDER', status: 'QUEUED' }, data: { status: 'CANCELED', finishedAt: tx.now } });
  await tx.db.job.update({ where: { id: jobId }, data: { ...data, status: 'FAILED', finishedAt: tx.now } });
  await recordEvent(tx, { jobId, kind: 'probe.blocked', message });
}

/**
 * O agente terminou a tarefa. A tarefa que não é mais desta máquina: 409, e nada muda.
 *
 * O job é travado POR ÚLTIMO (0.8.1), só para recontar: a tarefa, a tentativa e os arquivos são
 * gravados antes, com só a tarefa travada. O probe é a exceção: ele grava no job (os frames da cena,
 * as tarefas de render), e trava o job logo depois da tarefa.
 */
export async function completeTask(ctx: AgentCtx, taskId: string, input: CompleteRequest): Promise<void> {
  await runInTx(
    ctx,
    async (tx) => {
      const task = await lockHeldTaskRow(tx.db, taskId, tx.user.id);
      if (task === null) throw notHeld();
      if (task.kind === 'PROBE') {
        await lockJob(tx, task.jobId);
        await recordProbe(tx, task.jobId, input.probe);
      } else if (task.kind === 'RENDER') {
        // O tempo de cada frame (marco 8): antes de a tentativa fechar (é dela que sai a pista).
        await recordRenderedFrames(tx, { jobId: task.jobId, taskId, frames: framesOfFiles(input.files, input.timings?.frames ?? []), live: false });
      }
      await tx.db.task.update({
        where: { id: taskId },
        data: { status: 'DONE', machineId: null, leaseUntil: null, framesDone: task.frameCount, lastError: null, finishedAt: tx.now, ...NOT_YIELDING },
      });
      await tx.db.taskAttempt.updateMany({
        where: { taskId, machineId: tx.user.id, outcome: 'RUNNING' },
        data: {
          outcome: 'DONE',
          framesDone: Math.min(input.framesDone, task.frameCount),
          renderSeconds: input.renderSeconds,
          finishedAt: tx.now,
          // Os tempos de cada frame lidos do log (0.8.0): ficam na tentativa, para ver onde o frame vai.
          ...(input.timings === undefined ? {} : { timings: input.timings as unknown as Prisma.InputJsonValue }),
        },
      });
      await saveOutputs(tx, task.jobId, task.jobNumber, taskId, input.files);
      if (task.kind !== 'PROBE') await lockJob(tx, task.jobId);
      await recountJob(tx, task.jobId);
    },
    queueTx('complete'),
  );
  await touchMachine(ctx);
}

// ─────────────────────────────── O tempo de cada frame (marco 8) ───────────────────────────────

/** Um frame que terminou, com o tempo que o agente mediu (`null`: não mediu). */
interface FrameTime {
  readonly frame: number;
  readonly seconds: number | null;
  readonly redshiftSeconds: number | null;
}

/** Os frames dos arquivos de um fim de tarefa, cada um com o tempo do log (os `timings` do `complete`). */
function framesOfFiles(files: readonly OutputFileReport[], timings: readonly FrameTiming[]): FrameTime[] {
  const byFrame = new Map(timings.map((timing) => [timing.frame, timing]));
  const frames = [...new Set(files.map((file) => file.frame).filter((frame): frame is number => frame !== null))].sort((a, b) => a - b);
  return frames.map((frame) => ({ frame, seconds: byFrame.get(frame)?.seconds ?? null, redshiftSeconds: byFrame.get(frame)?.redshiftSeconds ?? null }));
}

/**
 * Grava os frames que terminaram (marco 8): o tempo, a máquina e a pista. O frame AO VIVO acabou agora:
 * a linha é trocada inteira (o frame renderizado de novo ganha a hora e o tempo novos). No FIM da
 * tarefa (`complete`, `yield`), o frame que esta tarefa já registrou ao vivo só ganha o tempo que
 * faltava (o ao vivo que terminou pelos arquivos parados não sabia); os outros nascem agora. Chamado
 * com a tentativa ainda RUNNING: é dela que sai a pista.
 */
async function recordRenderedFrames(tx: AgentCtx, input: { readonly jobId: string; readonly taskId: string; readonly frames: readonly FrameTime[]; readonly live: boolean }): Promise<void> {
  if (input.frames.length === 0) return;
  const attempt = await tx.db.taskAttempt.findFirst({ where: { taskId: input.taskId, machineId: tx.user.id, outcome: 'RUNNING' }, select: { lane: true } });
  const known = input.live
    ? []
    : await tx.db.renderedFrame.findMany({ where: { jobId: input.jobId, taskId: input.taskId, frame: { in: input.frames.map((item) => item.frame) } }, select: { frame: true } });
  const mine = new Set(known.map((row) => row.frame));
  for (const item of input.frames) {
    const where = { jobId_frame: { jobId: input.jobId, frame: item.frame } };
    const time = { seconds: item.seconds, redshiftSeconds: item.redshiftSeconds };
    if (mine.has(item.frame)) {
      if (item.seconds !== null || item.redshiftSeconds !== null) await tx.db.renderedFrame.update({ where, data: time });
      continue;
    }
    const row = { taskId: input.taskId, machineId: tx.user.id, lane: attempt?.lane ?? 0, ...time, finishedAt: tx.now };
    await tx.db.renderedFrame.upsert({ where, create: { jobId: input.jobId, frame: item.frame, ...row }, update: row });
  }
}

// ─────────────────────────────── Ceder (marco 5) ───────────────────────────────

/**
 * A máquina cedeu no fim de um frame (marco 5): um job urgente esperava, e o worker pediu
 * (`preempt.ts`). O C4D renderiza em ordem, então os `framesDone` feitos são os PRIMEIROS da tarefa,
 * e os arquivos que vêm (já no R2) têm que ser só deles — senão 422, e nada muda.
 *
 *   0 feitos          a tarefa volta inteira para a fila (sem contar falha, como o LOST);
 *   alguns feitos     a tarefa fica DONE só com eles, e o resto nasce como uma tarefa NOVA na fila,
 *                     com o maior índice do job + 1 (e as falhas que a tarefa já tinha);
 *   todos feitos      é um `complete` (a tarefa acabou antes de dar tempo de ceder).
 *
 * A tentativa fecha como YIELDED (no último caso, DONE), que não conta falha. Os contadores do job
 * são recontados. A tarefa que não é mais desta máquina: 409, e nada muda.
 *
 * Com frames já registrados ao vivo (0.7.0), os feitos são pelo menos eles: o corte nunca devolve
 * para a fila um frame que já está no R2 e na tela.
 */
export async function yieldTask(ctx: AgentCtx, taskId: string, input: YieldRequest): Promise<YieldResponse> {
  const reply = await runInTx(
    ctx,
    async (tx): Promise<YieldResponse> => {
      if (!(await lockHeldTask(tx.db, taskId, tx.user.id))) throw notHeld();
      const task = await tx.db.task.findUniqueOrThrow({
        where: { id: taskId },
        select: { ...CUT_SELECT, job: { select: { number: true } }, yieldFor: { select: { number: true } } },
      });
      if (task.kind !== 'RENDER' || task.frameStart === null || task.frameEnd === null) {
        throw new ConflictError('TASK_NOT_YIELDABLE', 'Only a render task can make room for another job.');
      }
      await lockJob(tx, task.jobId);
      const start = task.frameStart;
      const step = task.frameStep ?? 1;
      if (input.framesDone > task.frameCount) {
        const message = `This task has ${plural(task.frameCount, 'frame')}; ${input.framesDone} can't be done.`;
        throw new ValidationError(message, [{ path: 'framesDone', message, code: 'too_big' }]);
      }
      const kept = Math.max(input.framesDone, savedFrames(task));
      const keptEnd = lastFrameOf(start, step, kept);
      for (const file of input.files) {
        const frame = file.frame;
        if (kept === 0 || frame === null || frame < start || frame > keptEnd || (frame - start) % step !== 0) {
          const message = `${file.name} is not a file of the frames that were done.`;
          throw new ValidationError(message, [{ path: 'files', message, code: 'not_done' }]);
        }
      }
      const attempt = { taskId, machineId: tx.user.id, outcome: 'RUNNING' as const };
      const forJob = task.yieldFor === null ? '' : ` for urgent job #${task.yieldFor.number}`;
      // Os frames feitos ficam com a máquina e a pista (marco 8); o tempo, se o frame ao vivo já trouxe.
      await recordRenderedFrames(tx, { jobId: task.jobId, taskId, frames: framesOfFiles(input.files, []), live: false });

      if (kept === task.frameCount) {
        // Acabou antes de ceder: é o `complete` (sem evento, como todo fim normal).
        await tx.db.task.update({
          where: { id: taskId },
          data: { status: 'DONE', machineId: null, leaseUntil: null, framesDone: kept, lastError: null, finishedAt: tx.now, ...NOT_YIELDING },
        });
        await tx.db.taskAttempt.updateMany({ where: attempt, data: { outcome: 'DONE', framesDone: kept, renderSeconds: input.renderSeconds, finishedAt: tx.now } });
        await saveOutputs(tx, task.jobId, task.job.number, taskId, input.files);
      } else if (kept === 0) {
        await tx.db.task.update({ where: { id: taskId }, data: { status: 'QUEUED', machineId: null, leaseUntil: null, framesDone: 0, ...NOT_YIELDING } });
        await tx.db.taskAttempt.updateMany({ where: attempt, data: { outcome: 'YIELDED', framesDone: 0, renderSeconds: input.renderSeconds, finishedAt: tx.now } });
        await recordEvent(tx, {
          jobId: task.jobId,
          kind: 'task.yielded',
          message: `${taskName(task)} went back to the queue: ${tx.user.name} made room${forJob} before finishing a frame.`,
          data: { taskId, kept: 0, requeued: task.frameCount },
        });
      } else {
        const { saved, rest } = await splitTask(tx, taskId, task, kept, { failures: task.failures, lastError: task.lastError, final: false });
        await tx.db.taskAttempt.updateMany({ where: attempt, data: { outcome: 'YIELDED', framesDone: kept, renderSeconds: input.renderSeconds, finishedAt: tx.now } });
        await saveOutputs(tx, task.jobId, task.job.number, taskId, input.files);
        await recordEvent(tx, {
          jobId: task.jobId,
          kind: 'task.yielded',
          message: `${framesName(saved.start, saved.end, saved.step)} done on ${tx.user.name}; ${framesName(rest.start, rest.end, rest.step, true)} went back to the queue to make room${forJob}.`,
          data: { taskId, restTaskId: rest.id, kept, requeued: task.frameCount - kept },
        });
      }
      await recountJob(tx, task.jobId);
      return { ok: true, kept, requeued: task.frameCount - kept };
    },
    queueTx('yield'),
  );
  await touchMachine(ctx);
  return reply;
}

// ─────────────────────────────── Subir as saídas ───────────────────────────────

/**
 * Os links para a máquina subir as saídas da tarefa que ELA segura (`frames/job-12/<nome>`): um PUT
 * por arquivo, com o tipo e o tamanho exatos na assinatura, válido por `OUTPUT_URL_SECONDS`. A
 * tarefa que não é mais dela: 409 (`TASK_NOT_HELD`), e nenhum link sai. Sem bucket: 409
 * (`UPLOADS_OFF`) — o `claim` já tinha dito `uploadOutputs: false`.
 */
export async function signTaskOutputs(ctx: AgentCtx, taskId: string, files: UploadUrlsRequest['files']): Promise<UploadUrlsResponse> {
  const storage = ctx.storage;
  if (storage === undefined) throw new ConflictError('UPLOADS_OFF', 'This server has no bucket to upload outputs to.');
  const task = await ctx.db.task.findUnique({ where: { id: taskId }, select: { status: true, machineId: true, job: { select: { number: true } } } });
  if (task === null || task.status !== 'RUNNING' || task.machineId !== ctx.user.id) throw notHeld();
  const signed = await Promise.all(
    files.map(async (file) => {
      const name = file.name.replace(/\\/gu, '/');
      const key = frameKey(task.job.number, name);
      if (key === null) {
        const message = `${file.name} can't be an output name.`;
        throw new ValidationError(message, [{ path: 'files', message, code: 'invalid_name' }]);
      }
      const contentType = outputContentType(name);
      const url = await storage.signPut(key, { contentType, contentLength: file.bytes, expiresIn: OUTPUT_URL_SECONDS });
      return { name, key, url, contentType };
    }),
  );
  return { files: signed, expiresInSeconds: OUTPUT_URL_SECONDS };
}

// ─────────────────────────────── Um frame terminou (0.7.0) ───────────────────────────────

/** A posição (0, 1, 2…) do frame na tarefa `start..end` de `step` em `step`, ou `null`: não é dela. */
function framePosition(start: number, end: number, step: number, frame: number): number | null {
  if (frame < start || frame > end || (frame - start) % step !== 0) return null;
  return (frame - start) / step;
}

/**
 * OS FRAMES AO VIVO: um frame da tarefa que a máquina segura terminou, e os arquivos dele já estão no
 * R2. Registra os arquivos (`saveOutputs`: troca pelo nome, sem duplicar) e conta o frame na tarefa
 * (`framesSaved`, e o `framesDone` nunca abaixo dele), recontando o job — o painel mostra o frame na
 * próxima atualização.
 *
 * EM ORDEM: o frame tem que ser o próximo da tarefa, ou um já registrado (mandar de novo é o agente
 * que não ouviu a resposta, ou um AOV que chegou atrasado). Pular um é 409 `FRAME_OUT_OF_ORDER`: os
 * registrados são sempre os primeiros, e é por isso que a tarefa pode ser cortada neles. A tarefa que
 * não é mais desta máquina: 409 `TASK_NOT_HELD`; frame que não é dela, ou chave errada: 422. Em todos,
 * nada muda.
 */
export async function saveFrame(ctx: AgentCtx, taskId: string, input: FrameRequest): Promise<FrameResponse> {
  const reply = await runInTx(
    ctx,
    async (tx): Promise<FrameResponse> => {
      // Só a TAREFA é travada (0.8.1); o job só recebe a soma do frame, na última instrução.
      const task = await lockHeldTaskRow(tx.db, taskId, tx.user.id);
      if (task === null) throw notHeld();
      if (task.kind !== 'RENDER' || task.frameStart === null || task.frameEnd === null) {
        throw new ConflictError('TASK_HAS_NO_FRAMES', 'Only a render task has frames to save.');
      }
      const step = task.frameStep ?? 1;
      const position = framePosition(task.frameStart, task.frameEnd, step, input.frame);
      if (position === null) {
        const message = `Frame ${input.frame} is not one of the frames of this task (${frameRangeLabel(task.frameStart, task.frameEnd, step)}).`;
        throw new ValidationError(message, [{ path: 'frame', message, code: 'not_in_task' }]);
      }
      if (position > task.framesSaved) {
        const expected = task.frameStart + task.framesSaved * step;
        throw new ConflictError('FRAME_OUT_OF_ORDER', `Frame ${input.frame} came before frame ${expected}: the frames of a task are saved in order.`, {
          hint: 'Send the frames in the order they were rendered.',
        });
      }
      await saveOutputs(tx, task.jobId, task.jobNumber, taskId, input.files.map((file) => ({ ...file, frame: input.frame })));
      await recordRenderedFrames(tx, { jobId: task.jobId, taskId, frames: [{ frame: input.frame, seconds: input.seconds ?? null, redshiftSeconds: input.redshiftSeconds ?? null }], live: true });
      const framesSaved = Math.max(task.framesSaved, position + 1);
      const framesDone = Math.max(task.framesDone, framesSaved);
      if (framesSaved !== task.framesSaved || framesDone !== task.framesDone) await tx.db.task.update({ where: { id: taskId }, data: { framesSaved, framesDone } });
      if (framesDone !== task.framesDone) {
        await tx.db.taskAttempt.updateMany({ where: { taskId, machineId: tx.user.id, outcome: 'RUNNING' }, data: { framesDone } });
        await addJobFrames(tx.db, task.jobId, framesDone - task.framesDone, tx.now);
      }
      return { ok: true, framesSaved };
    },
    queueTx('frame'),
  );
  await touchMachine(ctx);
  return reply;
}

// ─────────────────────────────── Falhou ───────────────────────────────

/** O fim do log, até ~8 KB: é o fim que diz por que o render caiu. */
function logTail(log: string | null | undefined): string | null {
  if (log === null || log === undefined || log === '') return null;
  return log.length > LOG_TAIL_BYTES ? log.slice(-LOG_TAIL_BYTES) : log;
}

/**
 * O agente diz que a tarefa falhou. Falha de verdade: conta. Na terceira, a tarefa fica FAILED e o
 * job segue com as outras (e assenta FAILED no fim); antes disso, ela volta para a fila. O probe
 * que falha três vezes deixa o job FAILED ("Couldn't read the scene").
 *
 * Com frames já registrados ao vivo (0.7.0), a tarefa é CORTADA neles: eles ficam DONE (foram
 * renderizados e subiram), e a falha vai para o resto, que volta para a fila (ou fica FAILED, na
 * terceira) — "Retry failed" repete só o resto. Todos registrados: a tarefa fica DONE.
 */
export async function failTask(ctx: AgentCtx, taskId: string, input: FailRequest): Promise<{ readonly final: boolean }> {
  const reply = await runInTx(
    ctx,
    async (tx) => {
      if (!(await lockHeldTask(tx.db, taskId, tx.user.id))) throw notHeld();
      const task = await tx.db.task.findUniqueOrThrow({ where: { id: taskId }, select: CUT_SELECT });
      await lockJob(tx, task.jobId);
      const error = input.error.trim().slice(0, 4000);
      // Os frames que o agente já registrou (0.7.0) foram renderizados e subiram: ficam.
      const kept = savedFrames(task);
      const running = await tx.db.taskAttempt.findFirst({ where: { taskId, machineId: tx.user.id, outcome: 'RUNNING' }, select: { startedAt: true, slot: true, lane: true } });
      await tx.db.taskAttempt.updateMany({
        where: { taskId, machineId: tx.user.id, outcome: 'RUNNING' },
        data: { outcome: 'FAILED', error, logTail: logTail(input.logTail), framesDone: Math.max(kept, Math.min(input.framesDone, task.frameCount)), finishedAt: tx.now },
      });
      const kind = task.kind === 'PROBE' ? 'probe.failed' : 'task.failed';
      if (kept > 0 && kept === task.frameCount) {
        // Todos registrados antes de falhar: não sobrou frame para renderizar, e a falha não conta.
        await finishWhole(tx, taskId, task.frameCount);
        await recordEvent(tx, { jobId: task.jobId, kind, message: `${savedWhole(task)} before ${tx.user.name} failed, so the task is done: ${errorHeadline(error)}`, data: { taskId, kept, final: false } });
        await recountJob(tx, task.jobId);
        return { final: false };
      }
      const failures = task.failures + 1;
      const final = failures >= MAX_FAILURES;
      const count = `(${failures} of ${MAX_FAILURES}${final ? ', giving up' : ''})`;
      if (kept === 0) {
        await tx.db.task.update({
          where: { id: taskId },
          data: { status: final ? 'FAILED' : 'QUEUED', failures, lastError: error, machineId: null, leaseUntil: null, framesDone: 0, framesSaved: 0, finishedAt: final ? tx.now : null, ...NOT_YIELDING },
        });
        await recordEvent(tx, { jobId: task.jobId, kind, message: `${taskName(task)} failed on ${tx.user.name} ${count}: ${errorHeadline(error)}`, data: { taskId, failures, final } });
      } else {
        // O corte: os registrados ficam DONE; o resto volta (ou fica FAILED) com a falha contada. A
        // tentativa que falhou vai também para o resto (com 0 frames): é dele a falha, e a fila manda
        // a máquina que falhou para outra tarefa antes de devolver esta a ela.
        const { saved, rest } = await splitTask(tx, taskId, task, kept, { failures, lastError: error, final });
        await tx.db.taskAttempt.create({
          data: { taskId: rest.id, machineId: tx.user.id, outcome: 'FAILED', error, logTail: logTail(input.logTail), framesDone: 0, slot: running?.slot ?? 'RENDER', lane: running?.lane ?? 0, startedAt: running?.startedAt ?? tx.now, finishedAt: tx.now },
        });
        await recordEvent(tx, {
          jobId: task.jobId,
          kind,
          message: `${framesName(saved.start, saved.end, saved.step)} saved on ${tx.user.name}; ${framesName(rest.start, rest.end, rest.step, true)} failed ${count}: ${errorHeadline(error)}`,
          data: { taskId, restTaskId: rest.id, kept, failures, final },
        });
      }
      await recountJob(tx, task.jobId);
      return { final };
    },
    queueTx('fail'),
  );
  await touchMachine(ctx);
  return reply;
}
