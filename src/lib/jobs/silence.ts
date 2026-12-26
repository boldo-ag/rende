/**
 * O SILÊNCIO GERAL (0.8.1, a queda de 13/10/2026) — quando NENHUMA máquina chega ao servidor, o
 * problema é do servidor (ou do caminho até ele), e não das máquinas: o worker segura o vencimento
 * dos aluguéis até elas voltarem a ser ouvidas.
 *
 * Na queda, o servidor ficou ~3,5 min sem responder. As 4 pistas da VM continuavam renderizando e
 * mandando sinal de vida, que não chegava; o worker (outro processo, com o banco funcionando) viu os
 * aluguéis vencerem e devolveu 2 das 4 tarefas para a fila — e os frames feitos na queda foram
 * renderizados de novo. Máquina que sumiu de verdade é a que fica calada enquanto as OUTRAS são
 * ouvidas.
 *
 * O SINAL: o último contato de qualquer máquina (`max(Machine.lastSeenAt)`, gravado por todo pedido
 * do agente que o servidor atendeu — o sinal de vida, o pedido de tarefa a cada 5 s da máquina livre,
 * os frames). Com alguma máquina ligada, ele anda pelo menos a cada 15 s. Parado por
 * `silentAfterSeconds` (3 sinais de vida, 45 s): é o silêncio geral.
 *
 * A REGRA, por tarefa (o aluguel dela venceu em `leaseUntil`):
 *   - o aluguel venceu ANTES de o silêncio começar: a máquina dela já tinha sumido enquanto as
 *     outras eram ouvidas — vence, como sempre;
 *   - o silêncio começou antes de o aluguel vencer (o calado dela pode ser o do servidor): ela
 *     espera. Enquanto o silêncio dura, nada vence; quando as máquinas voltam a ser ouvidas, cada
 *     tarefa ganha um aluguel inteiro, contado da volta, para o sinal de vida dela chegar. Só então,
 *     se continuar calada, vence.
 *
 * Quando o worker sobe, ele não sabe o que aconteceu antes: conta como se um silêncio tivesse acabado
 * agora (nada vence no primeiro aluguel depois de subir). Um deploy atrasa em até um aluguel a volta
 * da tarefa de uma máquina que morreu — e nunca devolve a de uma máquina viva.
 *
 * O CUSTO, de propósito: numa farm de UMA máquina, se ela morre, o silêncio é geral, e a tarefa dela
 * espera (aparece rodando numa máquina Offline) até alguma máquina falar com o servidor — e então um
 * aluguel. Sem máquina nenhuma, ninguém pegaria a tarefa de qualquer jeito; e o agente que volta
 * devolve na hora a tarefa da pista dele (o "agente reiniciou" do `claim`).
 *
 * Puro: o worker guarda o estado (`SilenceWatch`) entre as voltas e lê o último contato do banco.
 */

import type { AgentTiming } from '@/lib/agent/timing';

/** Sem contato de máquina nenhuma por este tempo, é silêncio geral: 3 sinais de vida. */
export function silentAfterSeconds(timing: Pick<AgentTiming, 'heartbeatSeconds'>): number {
  return timing.heartbeatSeconds * 3;
}

/** O último silêncio geral que o worker viu. */
export interface SilenceWatch {
  /** O último contato antes dele (quando ele começou). `null`: nenhum silêncio visto. */
  readonly from: Date | null;
  /** Quando as máquinas voltaram a ser ouvidas. `null`: o silêncio continua (ou nenhum foi visto). */
  readonly until: Date | null;
}

/**
 * O estado do worker que acabou de subir: um silêncio "desde sempre" que acaba agora — nada vence no
 * primeiro aluguel, porque o worker não viu o que aconteceu antes dele.
 */
export function silenceAtStart(now: Date): SilenceWatch {
  return { from: new Date(0), until: now };
}

/** O silêncio geral agora, dado o último contato de qualquer máquina (`null`: nenhuma falou ainda). */
export function isSilent(now: Date, lastContact: Date | null, timing: Pick<AgentTiming, 'heartbeatSeconds'>): boolean {
  return lastContact === null || now.getTime() - lastContact.getTime() >= silentAfterSeconds(timing) * 1000;
}

/** A volta do worker: o estado novo, dado o último contato de qualquer máquina. */
export function watchSilence(previous: SilenceWatch, now: Date, lastContact: Date | null, timing: Pick<AgentTiming, 'heartbeatSeconds'>): SilenceWatch {
  const silent = isSilent(now, lastContact, timing);
  const ongoing = previous.from !== null && previous.until === null;
  if (silent) return ongoing ? previous : { from: lastContact ?? now, until: null };
  return ongoing ? { from: previous.from, until: now } : previous;
}

/**
 * A tarefa cujo aluguel venceu em `leaseUntil` espera (não volta para a fila agora)? `true` enquanto
 * o silêncio geral pode explicar o calado dela.
 */
export function holdsLease(watch: SilenceWatch, now: Date, leaseUntil: Date, timing: Pick<AgentTiming, 'leaseSeconds'>): boolean {
  if (watch.from === null) return false;
  // O aluguel venceu antes de o silêncio começar: a máquina dela já tinha sumido.
  if (leaseUntil.getTime() < watch.from.getTime()) return false;
  if (watch.until === null) return true;
  return now.getTime() < watch.until.getTime() + timing.leaseSeconds * 1000;
}
