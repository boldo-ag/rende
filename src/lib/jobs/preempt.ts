/**
 * A PREEMPÇÃO (marco 5, notas internas) — quem cede a máquina para o job urgente.
 *
 * Os blocos de 10 frames ficam (abrir a cena custa ~25 s por tarefa); o que muda é que a máquina
 * CEDE no fim do frame atual quando um job urgente espera.
 *
 *   QUEM DISPARA  um job urgente (prioridade de 76 a 100), mandado e não pausado (QUEUED ou
 *                 RENDERING), com tarefa de render na fila e sem pista livre que sirva para ele.
 *                 Pista livre (0.8.0; antes, "máquina livre"): uma pista de render sem render (pode
 *                 estar lendo uma cena) de uma máquina ligada, com sinal de vida recente
 *                 (`FREE_SEEN_SECONDS`) e com o sistema que o job pede. Uma máquina de duas pistas
 *                 com um render rodando tem uma pista livre.
 *   QUEM CEDE     tarefas de render rodando, de jobs com prioridade MENOR que a do urgente, numa
 *                 máquina ligada que sirva para ele: uma máquina para cada tarefa do urgente que
 *                 espera, descontando as que já estão cedendo para ele e as pistas livres que
 *                 servem (cada uma pega uma tarefa sozinha). Cede primeiro a de menor prioridade;
 *                 empatou, a que começou por último (perde menos trabalho e, se ainda abre a cena,
 *                 nem chegou a renderizar). O probe nunca cede.
 *   QUEM DECIDE   o worker, a cada volta (15 s): `requestYields`. Grava `yieldRequestedAt` (e o job
 *                 urgente) na tarefa e um evento no job dela.
 *   E DEPOIS      o sinal de vida da máquina responde `yield: true`; o agente termina o frame, mata
 *                 o C4D, sobe os frames prontos e chama `yield` (`yieldTask`, em `queue.ts`). Livre,
 *                 ela pede tarefa e pega o urgente: a prioridade vem primeiro na fila.
 *
 * Vários urgentes: na ordem da fila (prioridade, prazo, envio, número). Uma tarefa que já cede para
 * um não cede para outro, e uma pista livre conta para um só.
 *
 * O pedido não é desfeito: se o urgente for pausado ou cancelado enquanto a máquina termina o frame,
 * ela cede mesmo assim (perde só a abertura da cena) e pega o que estiver na frente da fila.
 *
 * `planYields` é puro (o teste unitário cobre a escolha); `requestYields` lê o banco, chama o plano
 * e grava cada pedido numa transação própria, com a tarefa travada e conferida de novo.
 */

import type { AgentTiming } from '@/lib/agent/timing';
import { DEFAULT_TIMING } from '@/lib/agent/timing';
import { URGENT_PRIORITY } from '@/lib/auth/permissions';
import { runInTx } from '@/lib/command';
import type { Ctx } from '@/lib/ctx';
import { lockRunningTaskSkipLocked } from '@/lib/db/queue-sql';

import { DEFAULT_RECIPE } from '@/lib/recipes/ids';
import { RUNS_REDSHIFT } from '@/lib/recipes/store';
import { recordEvent } from './events';
import { lockJob, QUEUE_TX, taskName } from './queue';

/**
 * Quanto tempo sem contato uma máquina ainda conta como livre. A máquina sem tarefa pede outra a
 * cada `pollSeconds` (5 s), e o pedido grava o contato; 30 s é folga de sobra para ela, e uma
 * máquina que caiu parada deixa de segurar o urgente em meio minuto (o `Offline` da tela espera o
 * aluguel inteiro, 3 min).
 */
export function freeSeenSeconds(timing: AgentTiming = DEFAULT_TIMING): number {
  return timing.heartbeatSeconds * 2;
}

/** Um job urgente que espera, na ordem da fila. */
export interface UrgentJob {
  readonly id: string;
  readonly number: number;
  readonly priority: number;
  readonly requiresOs: string | null;
  /** Para quem (marco 7): o job da empresa só usa máquina com "Acme available"; o pessoal, só as do dono. */
  readonly billing: 'COMPANY' | 'PERSONAL';
  readonly ownerId: string;
  /** As tarefas de render dele na fila. */
  readonly waiting: number;
  /** As tarefas de outros jobs que já estão cedendo para ele. */
  readonly yielding: number;
}

/** Uma tarefa de render rodando agora. */
export interface RunningRender {
  readonly taskId: string;
  readonly jobPriority: number;
  readonly machineOs: string | null;
  readonly machineEnabled: boolean;
  /** O dono e o "Acme available" da máquina (marco 7). */
  readonly machineOwnerId: string | null;
  readonly machineCompany: boolean;
  readonly startedAt: Date;
  /** Já pediram para ela ceder (para este ou outro urgente). */
  readonly yielding: boolean;
}

/**
 * Uma PISTA livre (0.8.0): uma pista de render sem render, de uma máquina ligada e viva. A máquina
 * de duas pistas sem render aparece duas vezes (cada pista pega uma tarefa sozinha); a de uma
 * pista, uma vez — o "máquina livre" de antes.
 */
export interface FreeLane {
  /** A máquina da pista. */
  readonly id: string;
  readonly os: string | null;
  readonly ownerId: string | null;
  readonly companyAvailable: boolean;
}

/** Um pedido: a tarefa `taskId` cede para o job urgente `forJobId`. */
export interface YieldPick {
  readonly taskId: string;
  readonly forJobId: string;
  readonly forJobNumber: number;
}

/** As pistas livres de uma máquina: as pistas dela menos os renders que ela segura. */
export function freeLanes(machine: {
  readonly id: string;
  readonly os: string | null;
  readonly ownerId: string | null;
  readonly companyAvailable: boolean;
  readonly renderLanes: number;
  readonly renders: number;
}): FreeLane[] {
  const lane: FreeLane = { id: machine.id, os: machine.os, ownerId: machine.ownerId, companyAvailable: machine.companyAvailable };
  return Array.from({ length: Math.max(0, machine.renderLanes - machine.renders) }, () => lane);
}

/** A máquina serve o job? O sistema, e (marco 7) a mesma regra do `claim`: Acme ou o dono. */
function serves(job: UrgentJob, machine: { readonly os: string | null; readonly ownerId: string | null; readonly companyAvailable: boolean }): boolean {
  if (job.requiresOs !== null && job.requiresOs !== machine.os) return false;
  return job.billing === 'COMPANY' ? machine.companyAvailable : machine.ownerId === job.ownerId;
}

/**
 * QUEM CEDE, puro. `urgent` vem na ordem da fila; `running`, todas as tarefas de render rodando;
 * `free`, as pistas livres (`freeLanes`). Devolve os pedidos novos (as tarefas que já cedem não voltam).
 */
export function planYields(urgent: readonly UrgentJob[], running: readonly RunningRender[], free: readonly FreeLane[]): YieldPick[] {
  const pool = [...free];
  const taken = new Set(running.filter((task) => task.yielding).map((task) => task.taskId));
  const picks: YieldPick[] = [];
  for (const job of urgent) {
    let need = job.waiting - job.yielding;
    // As pistas livres que servem pegam uma tarefa cada, sozinhas.
    for (let i = 0; i < pool.length && need > 0; ) {
      if (serves(job, pool[i] as FreeLane)) {
        pool.splice(i, 1);
        need -= 1;
      } else i += 1;
    }
    if (need <= 0) continue;
    const candidates = running
      .filter(
        (task) =>
          !taken.has(task.taskId) &&
          task.machineEnabled &&
          task.jobPriority < job.priority &&
          serves(job, { os: task.machineOs, ownerId: task.machineOwnerId, companyAvailable: task.machineCompany }),
      )
      .sort((a, b) => a.jobPriority - b.jobPriority || b.startedAt.getTime() - a.startedAt.getTime() || a.taskId.localeCompare(b.taskId));
    for (const task of candidates.slice(0, need)) {
      taken.add(task.taskId);
      picks.push({ taskId: task.taskId, forJobId: job.id, forJobNumber: job.number });
    }
  }
  return picks;
}

/**
 * Grava um pedido para ceder, com a tarefa travada e conferida de novo. `false`: ela mudou no meio
 * (terminou, cedeu, outro sinal de vida a segura). `forJobId`: o urgente que vai entrar (marco 5);
 * `null`: a máquina foi desligada (marco 7), e ela só para no fim do frame. `why` completa a frase do
 * evento ("paused to make room for urgent job #9").
 */
async function markYield(ctx: Ctx, pick: { readonly taskId: string; readonly forJobId: string | null; readonly why: string }): Promise<boolean> {
  return runInTx(
    ctx,
    async (tx) => {
      // Pula a tarefa que outra transação segura (um sinal de vida, o fim dela): fica para a próxima volta.
      if (!(await lockRunningTaskSkipLocked(tx.db, pick.taskId))) return false;
      const task = await tx.db.task.findUniqueOrThrow({
        where: { id: pick.taskId },
        select: { jobId: true, kind: true, frameStart: true, frameEnd: true, frameStep: true, machineId: true, yieldRequestedAt: true },
      });
      if (task.kind !== 'RENDER' || task.yieldRequestedAt !== null || task.machineId === null) return false;
      await lockJob(tx, task.jobId);
      await tx.db.task.update({ where: { id: pick.taskId }, data: { yieldRequestedAt: tx.now, yieldForJobId: pick.forJobId } });
      await recordEvent(tx, {
        jobId: task.jobId,
        kind: 'task.yielding',
        machineId: task.machineId,
        message: `${taskName(task)} ${pick.why}.`,
        data: { taskId: pick.taskId, forJobId: pick.forJobId },
      });
      return true;
    },
    { ...QUEUE_TX, label: 'mark-yield' },
  );
}

/**
 * O worker, a cada volta: pede para as máquinas certas cederem para os jobs urgentes que esperam.
 * Devolve os pedidos novos que gravou (o log do worker conta).
 */
export async function requestYields(ctx: Ctx, timing: AgentTiming = DEFAULT_TIMING): Promise<YieldPick[]> {
  const jobs = await ctx.db.job.findMany({
    // O job de outra receita não pede para ninguém ceder: as máquinas do Redshift não renderizam o frame dele.
    where: { priority: { gte: URGENT_PRIORITY }, recipeId: DEFAULT_RECIPE, status: { in: ['QUEUED', 'RENDERING'] }, tasks: { some: { kind: 'RENDER', status: 'QUEUED' } } },
    orderBy: [{ priority: 'desc' }, { deadline: { sort: 'asc', nulls: 'last' } }, { submittedAt: 'asc' }, { number: 'asc' }],
    select: {
      id: true,
      number: true,
      priority: true,
      requiresOs: true,
      billing: true,
      ownerId: true,
      _count: {
        select: {
          tasks: { where: { kind: 'RENDER', status: 'QUEUED' } },
          yieldingTasks: { where: { status: 'RUNNING', yieldRequestedAt: { not: null } } },
        },
      },
    },
  });
  if (jobs.length === 0) return [];
  const urgent = jobs.map(
    (job): UrgentJob => ({
      id: job.id,
      number: job.number,
      priority: job.priority,
      requiresOs: job.requiresOs,
      billing: job.billing,
      ownerId: job.ownerId,
      waiting: job._count.tasks,
      yielding: job._count.yieldingTasks,
    }),
  );

  const tasks = await ctx.db.task.findMany({
    // Só quem pode pegar o frame do urgente cede: a máquina que roda o Redshift (etapa 6).
    where: { kind: 'RENDER', status: 'RUNNING', machine: { is: RUNS_REDSHIFT } },
    select: {
      id: true,
      startedAt: true,
      yieldRequestedAt: true,
      job: { select: { priority: true } },
      machine: { select: { os: true, enabled: true, ownerId: true, companyAvailable: true } },
    },
  });
  const running = tasks.map(
    (task): RunningRender => ({
      taskId: task.id,
      jobPriority: task.job.priority,
      machineOs: task.machine?.os ?? null,
      machineEnabled: task.machine?.enabled ?? false,
      machineOwnerId: task.machine?.ownerId ?? null,
      machineCompany: task.machine?.companyAvailable ?? false,
      startedAt: task.startedAt ?? new Date(0),
      yielding: task.yieldRequestedAt !== null,
    }),
  );

  // As pistas livres (0.8.0): de cada máquina ligada e viva, as pistas dela menos os renders que ela segura.
  const seenSince = new Date(ctx.now.getTime() - freeSeenSeconds(timing) * 1000);
  const alive = await ctx.db.machine.findMany({
    where: { enabled: true, lastSeenAt: { gte: seenSince }, ...RUNS_REDSHIFT },
    select: { id: true, os: true, ownerId: true, companyAvailable: true, renderLanes: true, _count: { select: { tasks: { where: { kind: 'RENDER', status: 'RUNNING' } } } } },
  });
  const free = alive.flatMap((machine) =>
    freeLanes({ id: machine.id, os: machine.os, ownerId: machine.ownerId, companyAvailable: machine.companyAvailable, renderLanes: machine.renderLanes, renders: machine._count.tasks }),
  );

  const picks = planYields(urgent, running, free);
  const marked: YieldPick[] = [];
  for (const pick of picks) {
    if (await markYield(ctx, { taskId: pick.taskId, forJobId: pick.forJobId, why: `paused to make room for urgent job #${pick.forJobNumber}` })) marked.push(pick);
  }
  return marked;
}

/**
 * A máquina foi desligada (marco 7, os switches): os renders dela param no fim do frame atual — o
 * mesmo "ceder" do marco 5, sem urgente esperando. `company`: só os jobs da empresa (o "Acme available"
 * desligou); `all`: todos ("Takes jobs" desligou). O probe termina sozinho (é curto). Devolve quantos
 * pararam.
 */
export async function stopMachineRenders(ctx: Ctx, machine: { readonly id: string; readonly name: string }, scope: 'all' | 'company', switchLabel: string): Promise<number> {
  const tasks = await ctx.db.task.findMany({
    where: { machineId: machine.id, kind: 'RENDER', status: 'RUNNING', yieldRequestedAt: null, ...(scope === 'company' ? { job: { billing: 'COMPANY' } } : {}) },
    select: { id: true },
  });
  let stopped = 0;
  for (const task of tasks) {
    if (await markYield(ctx, { taskId: task.id, forJobId: null, why: `stops at the end of the current frame: "${switchLabel}" was switched off on ${machine.name}` })) stopped += 1;
  }
  return stopped;
}
