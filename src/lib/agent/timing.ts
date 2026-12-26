/**
 * Os TEMPOS do agente, do lado do servidor: o sinal de vida, a espera da fila vazia e o aluguel.
 *
 * Os padrões são os do protocolo (15 s, 5 s, 3 min). O aluguel pode ser encurtado pelo ambiente
 * (`RENDE_LEASE_SECONDS`) — só para testar a tarefa de máquina que sumiu sem esperar 3 minutos.
 * Valor que não é inteiro entre 20 s e 1 h é ignorado, com um aviso: um aluguel menor que dois
 * sinais de vida devolveria para a fila a tarefa de uma máquina que está viva.
 *
 * As regras recebem os tempos prontos (`AgentTiming`); só a borda (`request.ts`, as telas) lê o
 * ambiente. É o que deixa o teste passar o aluguel que quiser.
 */

import { HEARTBEAT_SECONDS, LEASE_SECONDS, POLL_SECONDS } from './protocol';

export interface AgentTiming {
  readonly heartbeatSeconds: number;
  readonly pollSeconds: number;
  readonly leaseSeconds: number;
}

export const DEFAULT_TIMING: AgentTiming = Object.freeze({
  heartbeatSeconds: HEARTBEAT_SECONDS,
  pollSeconds: POLL_SECONDS,
  leaseSeconds: LEASE_SECONDS,
});

const MIN_LEASE_SECONDS = 20;
const MAX_LEASE_SECONDS = 3600;

let warned = false;

/** Os tempos valendo, com o aluguel do ambiente quando ele é válido. */
export function agentTiming(env: Readonly<Record<string, string | undefined>> = process.env): AgentTiming {
  const raw = env['RENDE_LEASE_SECONDS'];
  if (raw === undefined || raw.trim() === '') return DEFAULT_TIMING;
  const lease = Number(raw);
  if (!Number.isInteger(lease) || lease < MIN_LEASE_SECONDS || lease > MAX_LEASE_SECONDS) {
    if (!warned) {
      warned = true;
      console.warn(`[agent] RENDE_LEASE_SECONDS="${raw}" ignored: use a whole number from ${MIN_LEASE_SECONDS} to ${MAX_LEASE_SECONDS}.`);
    }
    return DEFAULT_TIMING;
  }
  return { ...DEFAULT_TIMING, leaseSeconds: lease };
}
