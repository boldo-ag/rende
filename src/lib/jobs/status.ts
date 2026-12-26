/**
 * O STATUS DO JOB — as regras, puras (a tabela de notas internas).
 *
 *   DRAFT      a cena chegou e o job ainda não foi mandado. O probe já pode rodar.
 *   QUEUED     mandado; nenhuma tarefa de render rodou ainda. Com os frames da cena, espera o probe.
 *   RENDERING  alguma tarefa de render rodou, e ainda tem tarefa por fazer.
 *   PAUSED     parado por alguém: nada novo sai; o que está rodando termina.
 *   DONE       todas as tarefas de render feitas.
 *   FAILED     assentou com tarefa falhada, ou o probe falhou três vezes ("Couldn't read the scene").
 *   CANCELED   cancelado.
 *
 * QUEM MUDA O STATUS
 *   - a pessoa (dono ou admin): `submit`, `pause`, `resume`, `cancel`, `retry` (`canTakeAction`);
 *   - as tarefas: depois de cada mudança de tarefa, `settleJob` decide se o job começou (QUEUED →
 *     RENDERING, quando uma tarefa de render passa a rodar) ou assentou (nada na fila nem rodando:
 *     DONE, ou FAILED se alguma falhou de vez).
 *
 * RENDERING não volta para QUEUED entre uma tarefa e outra (a tela não pisca); quem volta um job
 * para QUEUED é o "Retry failed" de um job FAILED.
 *
 * Nada aqui toca o banco: `src/lib/jobs/queue.ts` conta as tarefas e chama estas funções dentro
 * da transação que mudou a tarefa.
 */

import type { JobStatus, TaskKind } from '@/lib/db/types';
import { ConflictError } from '@/lib/errors';

/** Falhas de verdade numa tarefa antes de ela ficar FAILED. Máquina que sumiu (LOST) não conta. */
export const MAX_FAILURES = 3;

/** As tarefas de RENDER de um job, por status (o probe fica de fora). */
export interface RenderTally {
  readonly queued: number;
  readonly running: number;
  readonly done: number;
  readonly failed: number;
  readonly canceled: number;
  /** Os frames das tarefas feitas e o progresso das que estão rodando. */
  readonly framesDone: number;
}

export const EMPTY_TALLY: RenderTally = Object.freeze({ queued: 0, running: 0, done: 0, failed: 0, canceled: 0, framesDone: 0 });

export function tallyTotal(tally: RenderTally): number {
  return tally.queued + tally.running + tally.done + tally.failed + tally.canceled;
}

/** O que o status do job carrega junto: quando começou e quando assentou. */
export interface JobClock {
  readonly status: JobStatus;
  readonly startedAt: Date | null;
  readonly finishedAt: Date | null;
}

/**
 * O job depois de uma mudança de tarefa (pegou, terminou, falhou, a máquina sumiu, o probe leu a
 * cena). Devolve o mesmo objeto quando nada muda.
 *
 * `probeFailed`: o probe falhou três vezes. O job fica FAILED na hora, mesmo com tarefa de render
 * na fila: sem ler a cena, a farm não sabe o que está renderizando. "Retry failed" destrava.
 */
export function settleJob(job: JobClock, tally: RenderTally, probeFailed: boolean, now: Date): JobClock {
  if (job.status === 'DONE' || job.status === 'CANCELED') return job;
  if (probeFailed) return job.status === 'FAILED' ? job : { ...job, status: 'FAILED', finishedAt: now };
  if (job.status === 'DRAFT' || job.status === 'FAILED') return job;

  // QUEUED, RENDERING e PAUSED: assentou? (Pausado também assenta: não sobrou nada para retomar.)
  if (tallyTotal(tally) > 0 && tally.queued + tally.running === 0) {
    return { ...job, status: tally.failed > 0 ? 'FAILED' : 'DONE', finishedAt: now };
  }
  if (job.status === 'QUEUED' && tally.running > 0) {
    return { ...job, status: 'RENDERING', startedAt: job.startedAt ?? now };
  }
  return job;
}

/**
 * A tarefa pode sair para uma máquina com o job neste status? O probe roda com o job em DRAFT,
 * QUEUED ou RENDERING (o rascunho já pode ler a cena); o render, só com o job mandado. PAUSED não
 * entrega nada novo. É a mesma regra do `WHERE` de `claimNextTaskRow` (`src/lib/db/queue-sql.ts`),
 * conferida de novo com o job travado.
 */
export function isClaimable(kind: TaskKind, jobStatus: JobStatus): boolean {
  if (kind === 'PROBE') return jobStatus === 'DRAFT' || jobStatus === 'QUEUED' || jobStatus === 'RENDERING';
  return jobStatus === 'QUEUED' || jobStatus === 'RENDERING';
}

/** Retomar um job pausado: RENDERING se alguma tarefa de render já rodou; senão, QUEUED. */
export function statusOnResume(tally: RenderTally): 'QUEUED' | 'RENDERING' {
  return tally.running + tally.done + tally.failed > 0 ? 'RENDERING' : 'QUEUED';
}

/**
 * "Retry failed": um job FAILED volta para QUEUED — ou para DRAFT, se ele nunca foi mandado (o
 * probe de um rascunho falhou). Num job que ainda anda, o status fica: só as tarefas voltam.
 */
export function statusOnRetry(job: { readonly status: JobStatus; readonly submittedAt: Date | null }): JobStatus {
  if (job.status !== 'FAILED') return job.status;
  return job.submittedAt === null ? 'DRAFT' : 'QUEUED';
}

// ─────────────────────────────── As ações ───────────────────────────────

export const JOB_ACTIONS = ['submit', 'pause', 'resume', 'cancel', 'retry'] as const;
export type JobAction = (typeof JOB_ACTIONS)[number];

/** De onde cada ação sai. */
const ALLOWED_FROM: Readonly<Record<JobAction, readonly JobStatus[]>> = {
  submit: ['DRAFT'],
  pause: ['QUEUED', 'RENDERING'],
  resume: ['PAUSED'],
  cancel: ['DRAFT', 'QUEUED', 'RENDERING', 'PAUSED', 'FAILED'],
  retry: ['QUEUED', 'RENDERING', 'PAUSED', 'FAILED'],
};

/** Onde a prioridade ainda importa (um job que terminou não disputa mais a fila). */
const PRIORITY_EDITABLE: readonly JobStatus[] = ['DRAFT', 'QUEUED', 'RENDERING', 'PAUSED', 'FAILED'];

/** O que a ação precisa saber do job. `failedTasks` conta o probe também. */
export interface ActionSubject {
  readonly status: JobStatus;
  readonly failedTasks: number;
}

/** A ação vale agora? É o que a tela usa para mostrar o botão, e a trava abaixo usa para recusar. */
export function canTakeAction(action: JobAction, job: ActionSubject): boolean {
  if (!ALLOWED_FROM[action].includes(job.status)) return false;
  return action !== 'retry' || job.failedTasks > 0;
}

export function canEditPriority(status: JobStatus): boolean {
  return PRIORITY_EDITABLE.includes(status);
}

function finished(status: JobStatus): ConflictError {
  return new ConflictError('JOB_FINISHED', status === 'DONE' ? 'This job is already done.' : 'This job was canceled.');
}

/** A trava: ação que não vale no status → 409, com a frase do porquê. */
export function requireAction(action: JobAction, job: ActionSubject): void {
  if (canTakeAction(action, job)) return;
  if (job.status === 'DONE' || job.status === 'CANCELED') throw finished(job.status);
  switch (action) {
    case 'submit':
      throw new ConflictError('JOB_ALREADY_SUBMITTED', 'This job was already sent to the farm.');
    case 'pause':
      throw new ConflictError('JOB_NOT_ACTIVE', 'Only a queued or rendering job can be paused.');
    case 'resume':
      throw new ConflictError('JOB_NOT_PAUSED', 'This job is not paused.');
    case 'cancel':
      throw finished(job.status);
    case 'retry':
      throw new ConflictError('NOTHING_TO_RETRY', job.failedTasks === 0 ? 'Nothing failed in this job.' : 'Send this job to the farm first.');
  }
}

export function requirePriorityEditable(status: JobStatus): void {
  if (!canEditPriority(status)) throw finished(status);
}

// ─────────────────────────────── Apagar (marco 6) ───────────────────────────────

/**
 * De onde dá para apagar (14/10/2026): só o job cancelado,
 * pausado ou concluído. O que anda (QUEUED, RENDERING) e o que falhou se cancelam antes; o
 * rascunho, também. Apagar não apaga as horas: o job só some das telas (`deleteJob`).
 */
const DELETABLE: readonly JobStatus[] = ['PAUSED', 'CANCELED', 'DONE'];

/** O que apagar precisa saber do job. */
export interface DeleteSubject {
  readonly status: JobStatus;
  /** Tarefas rodando agora (o probe de um rascunho, o fim de um job pausado, o cancelado parando). */
  readonly runningTasks: number;
  /** A entrega no Drive lendo os frames do R2 agora. */
  readonly delivering: boolean;
}

export function canDeleteJob(job: DeleteSubject): boolean {
  return DELETABLE.includes(job.status) && job.runningTasks === 0 && !job.delivering;
}

/** A trava do "Delete": 409, com o porquê. */
export function requireDeletable(job: DeleteSubject): void {
  if (canDeleteJob(job)) return;
  if (!DELETABLE.includes(job.status)) {
    throw new ConflictError('JOB_NOT_DELETABLE', 'Only a paused, canceled or done job can be deleted. Cancel this one first.');
  }
  if (job.runningTasks > 0) throw new ConflictError('JOB_STILL_RUNNING', 'A machine is still working on this job. Try again in a minute.');
  throw new ConflictError('JOB_DELIVERING', 'This job is being delivered to Drive. Try again when the delivery ends.');
}
