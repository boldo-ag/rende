/**
 * A PREVISÃO DA FILA (marco 12) — quando cada job acaba, do jeito mais simples que ainda acerta a ordem de
 * grandeza: as pistas livres da farm (uma pista = uma placa) trabalham os jobs na ordem em que a fila os
 * entrega (prioridade, depois quem chegou antes). O trabalho de um job é `frames que faltam × segundos por
 * frame`; ele acaba quando o trabalho dele e o de todos à frente cabem nas pistas.
 *
 *   fim do job = agora + (trabalho dele + o dos que vêm antes) ÷ pistas
 *
 * O tempo do frame é a média dos últimos 5 frames do próprio job; sem frame ainda, o de outro job do mesmo
 * projeto do Planner; sem nenhum, o job não tem previsão (e não entra na conta dos de trás: eles saem otimistas,
 * e a tela diz "at least"). Puro: o teste chama direto.
 */

export interface ForecastJob {
  readonly id: string;
  readonly number: number;
  readonly priority: number;
  readonly submittedAt: Date | null;
  readonly framesLeft: number;
  /** Segundos de placa por frame, ou `null`. */
  readonly secPerFrame: number | null;
}

export interface JobForecast {
  /** Segundos de placa que faltam (`null`: sem tempo de frame). */
  readonly workSec: number | null;
  readonly startAt: Date;
  readonly endAt: Date | null;
  /** Algum job à frente não tinha tempo de frame: a previsão é o mínimo. */
  readonly atLeast: boolean;
}

/** A ordem da fila: prioridade maior primeiro, depois quem foi mandado antes, depois o número. */
export function queueOrder<T extends Pick<ForecastJob, 'priority' | 'submittedAt' | 'number'>>(jobs: readonly T[]): T[] {
  return [...jobs].sort((a, b) => b.priority - a.priority || (a.submittedAt?.getTime() ?? Infinity) - (b.submittedAt?.getTime() ?? Infinity) || a.number - b.number);
}

/** A previsão de cada job (por id). `lanes` 0: ninguém trabalha, ninguém acaba. */
export function forecastQueue(jobs: readonly ForecastJob[], lanes: number, now: Date): Map<string, JobForecast> {
  const out = new Map<string, JobForecast>();
  let ahead = 0;
  let unknownAhead = false;
  for (const job of queueOrder(jobs)) {
    const work = job.secPerFrame === null ? null : Math.max(0, job.framesLeft) * job.secPerFrame;
    const startAt = lanes > 0 ? new Date(now.getTime() + (ahead / lanes) * 1000) : now;
    const endAt = work === null || lanes <= 0 ? null : new Date(now.getTime() + ((ahead + work) / lanes) * 1000);
    out.set(job.id, { workSec: work, startAt, endAt, atLeast: unknownAhead });
    if (work === null) unknownAhead = true;
    else ahead += work;
  }
  return out;
}

/** O trabalho de um conjunto de jobs (os sem tempo de frame não contam). */
export function totalWork(jobs: readonly ForecastJob[]): number {
  return jobs.reduce((sum, job) => sum + (job.secPerFrame === null ? 0 : Math.max(0, job.framesLeft) * job.secPerFrame), 0);
}
