/**
 * O `Ctx` de uma chamada do agente: o de sempre (`src/lib/ctx.ts`), com a máquina como ator e os
 * tempos que valem (`timing.ts`). Quem monta é `request.ts`, a partir do token; o teste monta à
 * mão, com o aluguel que quiser.
 */

import type { Ctx, MachineActor } from '@/lib/ctx';

import type { AgentTiming } from './timing';

export type AgentCtx = Ctx & {
  readonly user: MachineActor;
  readonly timing: AgentTiming;
};
