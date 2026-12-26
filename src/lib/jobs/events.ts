/**
 * A LINHA DO TEMPO DO JOB (`JobEvent`): o que aconteceu, numa frase em inglês para a tela, e quem
 * fez — a pessoa, a máquina, ou ninguém (o worker).
 *
 * Não é tudo que acontece: tarefa que começa e termina normalmente não vira evento (um job de 25
 * tarefas encheria a tela com 50 linhas iguais). Entram as decisões das pessoas, o começo e o fim
 * do job, o probe, e o que deu errado: tarefa que falhou e máquina que sumiu. E, desde o marco 5, a
 * máquina que cede para um job urgente (o pedido e o corte da tarefa). E, desde a 0.9.0, a entrega no
 * Drive: o pedido de uma pessoa, o zip entregue e a entrega que desistiu.
 *
 * A escrita acontece DENTRO da transação que mudou o job (o `ctx.db` é a transação), com o job
 * já travado — inserir o evento antes de travar o job abriria um deadlock de promoção de trava
 * (`src/lib/jobs/queue.ts` explica a ordem).
 */

import { actorMachineId, actorUserId, type Ctx } from '@/lib/ctx';
import type { Prisma } from '@/lib/db/types';

export const JOB_EVENT_KINDS = [
  'job.created',
  'job.submitted',
  'job.started',
  'job.paused',
  'job.resumed',
  'job.priority',
  'job.canceled',
  'job.retried',
  /** Marco 6: "Render again" — no job novo (de qual veio) e no de antes (qual nasceu dele). */
  'job.again',
  /** Marco 7: o "para quem" mudou ("Not Acme work", na auditoria do fim do mês). */
  'job.billing',
  /** Marco 12: o projeto do Planner mudou (de onde vem o prazo do render). */
  'job.project',
  'job.done',
  'job.failed',
  'probe.done',
  'probe.failed',
  /** O probe achou textura faltando em material padrão em uso num job já mandado (marco 4). */
  'probe.blocked',
  'task.failed',
  'task.lost',
  /** Marco 5: o worker pediu para a tarefa ceder a máquina a um job urgente. */
  'task.yielding',
  /** Marco 5: a máquina cedeu — os frames feitos ficaram, o resto voltou para a fila. */
  'task.yielded',
  /** 0.9.0: alguém pediu a entrega no Drive ("Deliver again", os frames de um job que falhou). */
  'delivery.requested',
  /** 0.9.0: o zip está no Drive, conferido. */
  'delivery.done',
  /** 0.9.0: a entrega desistiu (as tentativas acabaram, ou não há o que entregar). */
  'delivery.failed',
  /** Marco 10: as tarefas de upscale nasceram (o último frame do render terminou, ou o job avulso foi mandado). */
  'upscale.queued',
  /** Marco 10: o job tinha upscale, mas nenhuma imagem principal em PNG, JPG ou WebP. */
  'upscale.skipped',
] as const;

export type JobEventKind = (typeof JOB_EVENT_KINDS)[number];

export interface NewJobEvent {
  readonly jobId: string;
  readonly kind: JobEventKind;
  readonly message: string;
  /** A máquina de quem é o evento, quando não é ela quem age (a que sumiu, para o worker). */
  readonly machineId?: string | null;
  readonly data?: Prisma.InputJsonValue;
}

export async function recordEvent(ctx: Ctx, event: NewJobEvent): Promise<void> {
  await ctx.db.jobEvent.create({
    data: {
      jobId: event.jobId,
      kind: event.kind,
      message: event.message,
      actorUserId: actorUserId(ctx.user),
      machineId: event.machineId ?? actorMachineId(ctx.user),
      ...(event.data === undefined ? {} : { data: event.data }),
      createdAt: ctx.now,
    },
  });
}
