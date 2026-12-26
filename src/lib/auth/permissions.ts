/**
 * QUEM PODE O QUÊ no Rende — a política inteira, em funções puras (o desenho de outro app nosso:
 * `src/lib/auth/permissions.ts` de lá, com uma tabela no lugar de `if` espalhado).
 *
 *   - todo mundo logado VÊ todos os jobs e todas as máquinas;
 *   - todo mundo logado CRIA job;
 *   - só o DONO do job, ou um ADMIN, manda, pausa, retoma, cancela, repete as falhas e muda a
 *     prioridade dele;
 *   - a prioridade vai de 0 a 100 (padrão 50): ARTIST vai até 75; de 76 a 100 é a faixa
 *     "urgente", só de ADMIN;
 *   - máquinas (criar, ligar, desligar, token): só ADMIN.
 *
 * `can()` responde "este PAPEL pode, em princípio?". O que depende da LINHA (o dono do job) é a
 * segunda pergunta, `canManageJob`, com o dado em mãos.
 *
 * Os atores que não são gente: o `system` (o worker, um script de dev) passa por tudo — ele só
 * nasce fora de request; a máquina (`machine`) não faz nada daqui: ela só fala a API do agente.
 *
 * As frases de erro são lidas por gente: ficam em INGLÊS.
 */

import type { Actor } from '@/lib/ctx';
import type { Role } from '@/lib/db/types';
import { ForbiddenError, ValidationError } from '@/lib/errors';

// ─────────────────────────────── A prioridade ───────────────────────────────

export const PRIORITY_MIN = 0;
export const PRIORITY_MAX = 100;
export const DEFAULT_PRIORITY = 50;

/**
 * O começo da faixa URGENTE (76 a 100), só de ADMIN. Desde o marco 5, o job urgente que espera sem
 * máquina livre faz uma máquina de prioridade menor ceder no fim do frame (`src/lib/jobs/preempt.ts`).
 */
export const URGENT_PRIORITY = 76;

/** Até onde cada papel sobe. De 76 a 100 é a faixa urgente. */
const PRIORITY_CEILING: Readonly<Record<Role, number>> = { ADMIN: PRIORITY_MAX, ARTIST: URGENT_PRIORITY - 1, LESSOR: URGENT_PRIORITY - 1 };

/** A maior prioridade que o papel pode dar. */
export function priorityCeiling(role: Role): number {
  return PRIORITY_CEILING[role];
}

// ─────────────────────────────── A tabela ───────────────────────────────

export type Permission =
  /** Ver os jobs da empresa (o locador de fora não vê: só os jobs pessoais dele, como dono). */
  | 'job:read'
  | 'job:create'
  /** Mexer em QUALQUER job, não só nos seus. */
  | 'job:manage-any'
  /** Ver TODAS as máquinas (o locador vê só as dele, como dono). */
  | 'machine:read'
  | 'machine:manage'
  /** Os alertas da farm (marco 12): ver, dispensar, adiar e usar as sugestões. Só o admin. */
  | 'alert:manage';

const GRANTS: Readonly<Record<Role, ReadonlySet<Permission>>> = {
  ADMIN: new Set<Permission>(['job:read', 'job:create', 'job:manage-any', 'machine:read', 'machine:manage', 'alert:manage']),
  ARTIST: new Set<Permission>(['job:read', 'job:create', 'machine:read']),
  // Marco 7: manda job só pessoal (`requireBilling`), e vê os jobs e as máquinas dele como dono.
  LESSOR: new Set<Permission>(['job:create']),
};

/** A pergunta de papel, sem linha. */
export function can(role: Role, permission: Permission): boolean {
  return GRANTS[role].has(permission);
}

/** O mínimo que as perguntas precisam saber de uma pessoa. */
export interface Subject {
  readonly id: string;
  readonly role: Role;
}

/** Dono do job, ou quem pode mexer em qualquer job. */
export function canManageJob(subject: Subject, job: { readonly ownerId: string }): boolean {
  return job.ownerId === subject.id || can(subject.role, 'job:manage-any');
}

/**
 * Quem VÊ um job (marco 7): o dono e o admin, sempre; os outros, só job da empresa, e só com
 * `job:read` (o locador de fora não vê os jobs da empresa). O job pessoal de um locador é dele.
 */
export function canSeeJob(subject: Subject, job: { readonly ownerId: string; readonly billing: 'COMPANY' | 'PERSONAL' }): boolean {
  if (canManageJob(subject, job)) return true;
  return job.billing === 'COMPANY' && can(subject.role, 'job:read');
}

/** Quem VÊ uma máquina (marco 7): quem vê todas (`machine:read`), ou o dono dela. */
export function canSeeMachine(subject: Subject, machine: { readonly ownerId: string | null }): boolean {
  return can(subject.role, 'machine:read') || machine.ownerId === subject.id;
}

/** Os dois switches de uma máquina (marco 7). */
export type MachineSwitchName = 'takesJobs' | 'companyAvailable';

/**
 * Quem mexe num switch (marco 7): o dono, nos dois, nas máquinas dele; o admin, no "Takes jobs" de
 * qualquer máquina e no "Acme available" de qualquer uma para DESLIGAR — ligar o "Acme available"
 * de um locador é decisão do locador. Máquina da empresa (sem dono) não tem "Acme available".
 */
export function canSwitchMachine(subject: Subject, machine: { readonly ownerId: string | null }, name: MachineSwitchName, value: boolean): boolean {
  if (name === 'companyAvailable' && machine.ownerId === null) return false;
  if (machine.ownerId === subject.id) return true;
  if (!can(subject.role, 'machine:manage')) return false;
  return name === 'takesJobs' || !value;
}

// ─────────────────────────────── As travas ───────────────────────────────

function forbidden(message: string): ForbiddenError {
  return new ForbiddenError(message, { hint: 'Ask the job owner or a Rende admin.' });
}

/** A máquina fala a API do agente, e só ela. Uma regra de gente que recebe uma máquina recusa. */
function personOrSystem(actor: Actor): Subject | null {
  if (actor.kind === 'system') return null;
  if (actor.kind === 'machine') throw forbidden('A machine token cannot do this.');
  return actor;
}

/** Mandar, pausar, retomar, cancelar, repetir falhas, mudar a prioridade. */
export function requireJobManager(actor: Actor, job: { readonly ownerId: string }): void {
  const subject = personOrSystem(actor);
  if (subject === null || canManageJob(subject, job)) return;
  throw forbidden('Only the owner of this job or an admin can change it.');
}

/** Criar job. */
export function requireJobCreator(actor: Actor): void {
  const subject = personOrSystem(actor);
  if (subject === null || can(subject.role, 'job:create')) return;
  throw forbidden('Your role cannot send jobs to the farm.');
}

/** Criar, ligar, desligar e dar token a uma máquina. */
/** Os alertas da farm (marco 12): só o admin. */
export function requireAlertAdmin(actor: Actor): void {
  const subject = personOrSystem(actor);
  if (subject === null || can(subject.role, 'alert:manage')) return;
  throw new ForbiddenError('Only an admin can see the farm alerts.', { hint: 'Ask a Rende admin.' });
}

export function requireMachineAdmin(actor: Actor): void {
  const subject = personOrSystem(actor);
  if (subject === null || can(subject.role, 'machine:manage')) return;
  throw new ForbiddenError('Only an admin can manage machines.', { hint: 'Ask a Rende admin.' });
}

/**
 * A prioridade vale e cabe no papel? Fora de 0–100 é entrada errada (422); acima do teto do papel
 * é falta de permissão (403), com o teto no texto.
 */
export function requirePriorityAllowed(actor: Actor, priority: number): void {
  if (!Number.isInteger(priority) || priority < PRIORITY_MIN || priority > PRIORITY_MAX) {
    const message = `Priority goes from ${PRIORITY_MIN} to ${PRIORITY_MAX}.`;
    throw new ValidationError(message, [{ path: 'priority', message, code: 'out_of_range' }]);
  }
  const subject = personOrSystem(actor);
  if (subject === null) return;
  const ceiling = priorityCeiling(subject.role);
  if (priority > ceiling) {
    throw new ForbiddenError(`Your role can set priority up to ${ceiling}. ${ceiling + 1} to ${PRIORITY_MAX} is the urgent range, for admins.`, {
      hint: 'Ask a Rende admin to raise it.',
      details: { ceiling },
    });
  }
}
