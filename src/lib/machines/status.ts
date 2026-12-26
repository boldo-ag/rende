/**
 * O STATUS DA MÁQUINA não é gravado: sai do que já está no banco — puro.
 *
 *   Disabled   desligada pelo admin (vence tudo: ela não recebe tarefa nova);
 *   Offline    sem sinal há mais que o aluguel (3 min) — ou nunca falou;
 *   Rendering  segura uma tarefa;
 *   Idle       viva e livre.
 *
 * Gravar o status seria ter duas verdades (a coluna e o `lastSeenAt`) que divergem no primeiro
 * apagão: a máquina que caiu não avisa que caiu.
 */

import type { Tone } from '@/lib/jobs/labels';

export type MachineStatus = 'DISABLED' | 'OFFLINE' | 'RENDERING' | 'IDLE';

export interface MachineLiveness {
  readonly enabled: boolean;
  readonly lastSeenAt: Date | null;
}

export function machineStatus(machine: MachineLiveness, holdsTask: boolean, now: Date, offlineAfterSeconds: number): MachineStatus {
  if (!machine.enabled) return 'DISABLED';
  if (machine.lastSeenAt === null || now.getTime() - machine.lastSeenAt.getTime() > offlineAfterSeconds * 1000) return 'OFFLINE';
  return holdsTask ? 'RENDERING' : 'IDLE';
}

export const MACHINE_STATUS_LABEL: Readonly<Record<MachineStatus, string>> = {
  DISABLED: 'Disabled',
  OFFLINE: 'Offline',
  RENDERING: 'Rendering',
  IDLE: 'Idle',
};

/** Rendering anda (roxo); Offline é atenção (laranja: a máquina sumida); o resto espera. */
export const MACHINE_STATUS_TONE: Readonly<Record<MachineStatus, Tone>> = {
  DISABLED: 'neutral',
  OFFLINE: 'caution',
  RENDERING: 'brand',
  IDLE: 'neutral',
};
