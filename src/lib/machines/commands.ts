/**
 * AS MÁQUINAS — criar, ligar e desligar, e dar token. Só ADMIN (ou o `system` dos scripts de dev).
 *
 * O TOKEN aparece UMA VEZ: `createMachine` e `issueMachineToken` são os únicos lugares do produto
 * que devolvem o valor cru, e ele não é gravado nem escrito em log — só o SHA-256 e um prefixo
 * curto vão para o banco (`src/lib/agent/token.ts`). Perdeu: gera outro. Dar token novo revoga os
 * anteriores da máquina: um agente só, uma credencial só.
 *
 * Desligar a máquina não derruba o render que ela está fazendo: ela termina a tarefa e não recebe
 * outra (o mesmo jeito do "pausar" do job).
 */

import { z } from 'zod';

import { companyLabel, companyName, farmOf } from '@/lib/farm';
import { RecipeId } from '@/lib/recipes/schema';

import { mintMachineToken } from '@/lib/agent/token';
import { canSeeMachine, canSwitchMachine, requireMachineAdmin, type MachineSwitchName } from '@/lib/auth/permissions';
import { parseInput, runInTx } from '@/lib/command';
import { requireUser, type Ctx } from '@/lib/ctx';
import type { MachineKind } from '@/lib/db/types';
import { ConflictError, ForbiddenError, NotFoundError } from '@/lib/errors';
import { stopMachineRenders } from '@/lib/jobs/preempt';

export const MACHINE_KINDS = ['TOWER', 'CLOUD', 'MAC'] as const;

export const CreateMachineInput = z.object({
  /** O nome da tela, como o Deadline chamava o worker: `TOWER-01`. */
  name: z
    .string()
    .trim()
    .min(1, 'Give the machine a name.')
    .max(64)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u, 'Use letters, numbers, dots, dashes or underscores, like TOWER-01.'),
  kind: z.enum(MACHINE_KINDS),
});
export type CreateMachineInput = z.input<typeof CreateMachineInput>;

export interface IssuedToken {
  /** O token cru. Aparece aqui e em nenhum outro lugar, nunca mais. */
  readonly token: string;
  readonly prefix: string;
}

export interface CreatedMachine extends IssuedToken {
  readonly machine: { readonly id: string; readonly name: string; readonly kind: MachineKind };
}

/** Revoga os tokens vivos da máquina e cunha um novo (dentro da transação de quem chama). */
async function mintFor(tx: Ctx, machineId: string, expiresAt: Date | null): Promise<IssuedToken> {
  await tx.db.machineToken.updateMany({ where: { machineId, revokedAt: null }, data: { revokedAt: tx.now } });
  const minted = mintMachineToken();
  await tx.db.machineToken.create({ data: { machineId, hash: minted.hash, prefix: minted.prefix, expiresAt, createdAt: tx.now } });
  return { token: minted.token, prefix: minted.prefix };
}

/** O Postgres recusou por nome repetido (a corrida entre o `findFirst` e o `create`). */
function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002';
}

export async function createMachine(ctx: Ctx, input: unknown): Promise<CreatedMachine> {
  const data = parseInput(CreateMachineInput, input);
  requireMachineAdmin(ctx.user);
  const taken = (): ConflictError => new ConflictError('MACHINE_NAME_TAKEN', `There is already a machine named ${data.name}.`, { hint: 'Pick another name, or give that machine a new token.' });
  try {
    return await runInTx(ctx, async (tx) => {
      // Sem diferença de caixa: `tower-01` e `TOWER-01` são a mesma torre.
      const existing = await tx.db.machine.findFirst({ where: { name: { equals: data.name, mode: 'insensitive' } }, select: { id: true, name: true, removedAt: true } });
      // A que foi apagada com histórico volta, com o mesmo nome, as horas dela e um token novo.
      if (existing !== null && existing.removedAt !== null) {
        const machine = await tx.db.machine.update({ where: { id: existing.id }, data: { removedAt: null, enabled: true, kind: data.kind }, select: { id: true, name: true, kind: true } });
        return { machine, ...(await mintFor(tx, machine.id, null)) };
      }
      if (existing !== null) throw taken();
      const machine = await tx.db.machine.create({ data: { name: data.name, kind: data.kind, createdAt: tx.now }, select: { id: true, name: true, kind: true } });
      return { machine, ...(await mintFor(tx, machine.id, null)) };
    });
  } catch (error) {
    throw isUniqueViolation(error) ? taken() : error;
  }
}

export const IssueMachineTokenInput = z.object({
  machineId: z.string().trim().min(1).max(64),
  /** Para a VM da nuvem: o token morre com ela. */
  expiresAt: z.iso.datetime({ offset: true }).nullable().default(null),
});
export type IssueMachineTokenInput = z.input<typeof IssueMachineTokenInput>;

/**
 * Token novo para a máquina (os anteriores param de valer na hora). O admin, ou (marco 7) o dono da
 * máquina, para instalar o agente nela.
 */
export async function issueMachineToken(ctx: Ctx, input: unknown): Promise<IssuedToken> {
  const data = parseInput(IssueMachineTokenInput, input);
  const owner = ctx.user.kind === 'user' ? await ctx.db.machine.count({ where: { id: data.machineId, ownerId: ctx.user.id } }) : 0;
  if (owner === 0) requireMachineAdmin(ctx.user);
  return runInTx(ctx, async (tx) => {
    const machine = await tx.db.machine.findUnique({ where: { id: data.machineId }, select: { id: true } });
    if (machine === null) throw new NotFoundError('Machine', data.machineId);
    return mintFor(tx, machine.id, data.expiresAt === null ? null : new Date(data.expiresAt));
  });
}

export const EnsureMachineTokenInput = z.object({
  name: CreateMachineInput.shape.name,
  /** O tipo, para criar a máquina. Na que já existe, não muda nada (só avisa, se for outro). */
  kind: z.enum(MACHINE_KINDS).nullable().default(null),
});
export type EnsureMachineTokenInput = z.input<typeof EnsureMachineTokenInput>;

export interface EnsuredMachineToken extends IssuedToken {
  readonly machine: { readonly id: string; readonly name: string; readonly kind: MachineKind };
  /** A máquina nasceu agora (não existia com esse nome). */
  readonly created: boolean;
}

/**
 * O token da máquina pelo NOME (o `worker/cli/machine-token.ts`, 0.8.0): cria a máquina se ela não
 * existe (aí o tipo é obrigatório) e, se existe, dá um token novo (os anteriores param de valer). O
 * nome não diferencia caixa, como no "Add machine". É o caminho para o token ir direto do servidor
 * para a VM, sem passar pela tela de ninguém.
 */
export async function ensureMachineToken(ctx: Ctx, input: unknown): Promise<EnsuredMachineToken> {
  const data = parseInput(EnsureMachineTokenInput, input);
  requireMachineAdmin(ctx.user);
  const existing = await ctx.db.machine.findFirst({ where: { name: { equals: data.name, mode: 'insensitive' } }, select: { id: true, name: true, kind: true } });
  if (existing === null) {
    if (data.kind === null) throw new ConflictError('MACHINE_KIND_NEEDED', `There is no machine named ${data.name} yet; say its kind (TOWER, CLOUD or MAC) to create it.`);
    const created = await createMachine(ctx, { name: data.name, kind: data.kind });
    return { ...created, created: true };
  }
  const issued = await issueMachineToken(ctx, { machineId: existing.id });
  return { ...issued, machine: existing, created: false };
}

// ─────────────────────────────── Os switches (marco 7) ───────────────────────────────

export const SetMachineSwitchInput = z.object({
  machineId: z.string().trim().min(1).max(64),
  switch: z.enum(['takesJobs', 'companyAvailable']),
  value: z.boolean(),
});
export type SetMachineSwitchInput = z.input<typeof SetMachineSwitchInput>;

/** O nome do switch na tela (vai no evento do job que parou). */
export const switchLabel = (name: MachineSwitchName): string => (name === 'takesJobs' ? 'Takes jobs' : `${companyLabel(farmOf())} available`);

/**
 * Ligar ou desligar um switch (`canSwitchMachine`: o dono nos dois, nas máquinas dele; o admin no
 * "Takes jobs" de qualquer uma e no "Acme available" só para desligar). Fica gravado (`MachineSwitch`).
 * DESLIGAR para os renders no fim do frame atual (`stopMachineRenders`): "Takes jobs", todos; "Acme
 * available", só os da empresa. O resto de cada bloco volta para a fila, sem frame perdido.
 */
export async function setMachineSwitch(ctx: Ctx, input: unknown): Promise<{ readonly id: string; readonly switch: MachineSwitchName; readonly value: boolean; readonly stopping: number }> {
  const data = parseInput(SetMachineSwitchInput, input);
  const actor = requireUser(ctx);
  const machine = await ctx.db.machine.findUnique({ where: { id: data.machineId }, select: { id: true, name: true, ownerId: true, enabled: true, companyAvailable: true } });
  if (machine === null || !canSeeMachine(actor, machine)) throw new NotFoundError('Machine', data.machineId);
  if (!canSwitchMachine(actor, machine, data.switch, data.value)) {
    throw new ForbiddenError(
      data.switch === 'companyAvailable' && machine.ownerId === null
        ? `A ${companyName(farmOf())} machine always takes its jobs.`
        : data.switch === 'companyAvailable' && data.value
          ? `Only the owner of this machine can make it available to ${companyName(farmOf())}.`
          : 'Only the owner of this machine or an admin can switch it.',
      { hint: 'Ask a Rende admin.' },
    );
  }
  const field = data.switch === 'takesJobs' ? 'enabled' : 'companyAvailable';
  const current = data.switch === 'takesJobs' ? machine.enabled : machine.companyAvailable;
  if (current !== data.value) {
    await runInTx(ctx, async (tx) => {
      await tx.db.machine.update({ where: { id: machine.id }, data: { [field]: data.value } });
      await tx.db.machineSwitch.create({ data: { machineId: machine.id, switch: data.switch, value: data.value, actorUserId: actor.id, createdAt: tx.now } });
    });
  }
  const stopping = data.value ? 0 : await stopMachineRenders(ctx, machine, data.switch === 'takesJobs' ? 'all' : 'company', switchLabel(data.switch));
  return { id: machine.id, switch: data.switch, value: data.value, stopping };
}

/** O "Takes jobs" pelo nome de antes (a 0.2.0 chamava de ligar e desligar a máquina). */
export async function setMachineEnabled(ctx: Ctx, input: unknown): Promise<{ readonly id: string; readonly enabled: boolean }> {
  const data = parseInput(z.object({ machineId: z.string().trim().min(1).max(64), enabled: z.boolean() }), input);
  await setMachineSwitch(ctx, { machineId: data.machineId, switch: 'takesJobs', value: data.enabled });
  return { id: data.machineId, enabled: data.enabled };
}

// ─────────────────────────────── As receitas (21/12/2026) ───────────────────────────────

export const SetMachineRecipeInput = z.object({
  machineId: z.string().trim().min(1).max(64),
  recipeId: RecipeId,
  value: z.boolean(),
});
export type SetMachineRecipeInput = z.input<typeof SetMachineRecipeInput>;

/**
 * O switch de um renderizador na máquina (só admin): ela pega tarefa de job com aquela receita, se o agente
 * dela roda a receita. Desligar é o rollback da máquina: nada novo da receita sai para ela, e o que já roda
 * termina. Fica gravado com os outros switches (`recipe:<id>`).
 */
export async function setMachineRecipe(ctx: Ctx, input: unknown): Promise<{ readonly id: string; readonly recipeId: string; readonly enabled: boolean }> {
  const data = parseInput(SetMachineRecipeInput, input);
  requireMachineAdmin(ctx.user);
  const actor = requireUser(ctx);
  const machine = await ctx.db.machine.findUnique({ where: { id: data.machineId }, select: { id: true, removedAt: true } });
  if (machine === null || machine.removedAt !== null) throw new NotFoundError('Machine', data.machineId);
  const recipe = await ctx.db.recipe.findUnique({ where: { id: data.recipeId }, select: { id: true } });
  if (recipe === null) throw new NotFoundError('Renderer', data.recipeId);
  const key = { machineId_recipeId: { machineId: machine.id, recipeId: recipe.id } };
  const row = await ctx.db.machineRecipe.findUnique({ where: key, select: { enabled: true } });
  if (row?.enabled !== data.value) {
    await runInTx(ctx, async (tx) => {
      await tx.db.machineRecipe.upsert({ where: key, create: { machineId: machine.id, recipeId: recipe.id, enabled: data.value, seenAt: null }, update: { enabled: data.value } });
      await tx.db.machineSwitch.create({ data: { machineId: machine.id, switch: `recipe:${recipe.id}`, value: data.value, actorUserId: actor.id, createdAt: tx.now } });
    });
  }
  return { id: machine.id, recipeId: recipe.id, enabled: data.value };
}

// ─────────────────────────────── O locador (marco 7) ───────────────────────────────

export const SetMachineLessorInput = z.object({
  machineId: z.string().trim().min(1).max(64),
  /** Quem aluga a máquina. Nulo: a máquina é da empresa. */
  ownerId: z.string().trim().min(1).max(64).nullable(),
  /** R$ por placa por hora (ex.: 1.5 = R$ 2.160 por 2 placas no mês cheio). Nulo: a empresa não paga. */
  gpuHourRate: z.number().min(0).max(1000).nullable(),
});
export type SetMachineLessorInput = z.input<typeof SetMachineLessorInput>;

/**
 * O admin diz de quem é a máquina e quanto a empresa paga por placa por hora. Máquina que volta a ser
 * da empresa volta a aceitar job da empresa ("Acme available" ligado: a da empresa não tem o switch).
 */
export async function setMachineLessor(ctx: Ctx, input: unknown): Promise<{ readonly id: string; readonly ownerId: string | null; readonly gpuHourRate: number | null }> {
  const data = parseInput(SetMachineLessorInput, input);
  requireMachineAdmin(ctx.user);
  if (data.ownerId !== null && (await ctx.db.user.count({ where: { id: data.ownerId } })) === 0) throw new NotFoundError('Person', data.ownerId);
  const updated = await ctx.db.machine.updateMany({
    where: { id: data.machineId },
    data: { ownerId: data.ownerId, gpuHourRate: data.gpuHourRate, ...(data.ownerId === null ? { companyAvailable: true } : {}) },
  });
  if (updated.count === 0) throw new NotFoundError('Machine', data.machineId);
  return { id: data.machineId, ownerId: data.ownerId, gpuHourRate: data.gpuHourRate };
}

// ─────────────────────────────── Atualizar o agente (marco 8) ───────────────────────────────

export const RequestAgentUpdateInput = z.object({ machineId: z.string().trim().min(1).max(64) });

/** Os sistemas em que o agente se atualiza sozinho: o Windows (a tarefa agendada o religa) e o Linux. */
export const SELF_UPDATING_OS: readonly string[] = ['windows', 'linux'];

/**
 * "Update agent" (só admin, marco 8): o agente para NA HORA o que estiver fazendo (o frame no meio é
 * renderizado de novo depois; os prontos ficam), baixa a versão nova do servidor, troca o próprio
 * arquivo e reinicia — a tarefa agendada do Windows o religa. O pedido some no `hello` seguinte. No Mac
 * o agente roda à mão: a frase diz para atualizar lá.
 */
export async function requestAgentUpdate(ctx: Ctx, input: unknown): Promise<{ readonly id: string; readonly requestedAt: Date }> {
  const data = parseInput(RequestAgentUpdateInput, input);
  requireMachineAdmin(ctx.user);
  const machine = await ctx.db.machine.findUnique({ where: { id: data.machineId }, select: { id: true, name: true, os: true, removedAt: true } });
  if (machine === null || machine.removedAt !== null) throw new NotFoundError('Machine', data.machineId);
  if (machine.os === null || !SELF_UPDATING_OS.includes(machine.os)) {
    throw new ConflictError('CANNOT_SELF_UPDATE', `${machine.name} runs the agent by hand (${machine.os ?? 'unknown system'}): update it on the machine.`);
  }
  await ctx.db.machine.update({ where: { id: machine.id }, data: { updateRequestedAt: ctx.now } });
  return { id: machine.id, requestedAt: ctx.now };
}

// ─────────────────────────────── A manutenção pelo painel (marco 9) ───────────────────────────────

export const MAINTENANCE_ACTIONS = ['restart', 'clean', 'log'] as const;
export type MaintenanceAction = (typeof MAINTENANCE_ACTIONS)[number];

export const RequestMaintenanceInput = z.object({ machineId: z.string().trim().min(1).max(64), action: z.enum(MAINTENANCE_ACTIONS) });

/**
 * Os pedidos de manutenção do admin (marco 9), que o agente pega no próximo estado (até 30 s):
 *   - `restart`, "Restart machine": o agente para NA HORA (o frame no meio volta para a fila) e reinicia
 *     o computador; a tarefa agendada religa o agente, e o `hello` dele apaga o pedido. Windows e Linux;
 *   - `clean`, "Clean cache": apaga o cache sem uso (cenas e frames) e os crashes velhos do C4D, e diz
 *     quanto liberou;
 *   - `log`, "Show agent log": manda o fim do log do agente para o painel.
 */
export async function requestMaintenance(ctx: Ctx, input: unknown): Promise<{ readonly id: string; readonly action: MaintenanceAction; readonly requestedAt: Date }> {
  const data = parseInput(RequestMaintenanceInput, input);
  requireMachineAdmin(ctx.user);
  const machine = await ctx.db.machine.findUnique({ where: { id: data.machineId }, select: { id: true, name: true, os: true, removedAt: true } });
  if (machine === null || machine.removedAt !== null) throw new NotFoundError('Machine', data.machineId);
  if (data.action === 'restart' && (machine.os === null || !SELF_UPDATING_OS.includes(machine.os))) {
    throw new ConflictError('CANNOT_RESTART', `${machine.name} runs the agent by hand (${machine.os ?? 'unknown system'}): restart it on the machine.`);
  }
  const field = data.action === 'restart' ? 'restartRequestedAt' : data.action === 'clean' ? 'cleanRequestedAt' : 'logRequestedAt';
  await ctx.db.machine.update({ where: { id: machine.id }, data: { [field]: ctx.now } });
  return { id: machine.id, action: data.action, requestedAt: ctx.now };
}

// ─────────────────────────────── Apagar (14/10/2026) ───────────────────────────────

export const RemoveMachineInput = z.object({ machineId: z.string().trim().min(1).max(64) });

/**
 * Apagar uma máquina (só admin). Ela não pode estar segurando tarefa: desligue o "Takes jobs" e espere
 * o frame atual. A que nunca renderizou some de verdade (os tokens e os switches vão junto). A que tem
 * histórico só sai da tela (`removedAt`): os tokens são revogados (o agente dela para de entrar) e as
 * horas dela continuam no relatório. "Add machine" com o mesmo nome a traz de volta.
 */
export async function removeMachine(ctx: Ctx, input: unknown): Promise<{ readonly id: string; readonly removed: 'deleted' | 'archived' }> {
  const data = parseInput(RemoveMachineInput, input);
  requireMachineAdmin(ctx.user);
  return runInTx(ctx, async (tx) => {
    const machine = await tx.db.machine.findUnique({ where: { id: data.machineId }, select: { id: true, name: true, removedAt: true } });
    if (machine === null || machine.removedAt !== null) throw new NotFoundError('Machine', data.machineId);
    // A da nuvem com a VM ligada (marco 11): primeiro o "Shut down", que devolve a licença e apaga a VM.
    if ((await tx.db.cloudVm.count({ where: { machineId: machine.id, status: { not: 'OFF' } } })) > 0) {
      throw new ConflictError('CLOUD_MACHINE_ON', `${machine.name} is still on in the cloud.`, { hint: 'Shut it down first: that gives the Maxon license back and deletes the VM.' });
    }
    const running = await tx.db.task.count({ where: { machineId: machine.id, status: 'RUNNING' } });
    if (running > 0) {
      throw new ConflictError('MACHINE_BUSY', `${machine.name} is working on a task.`, { hint: 'Switch off "Takes jobs", wait for the current frame, then delete it.' });
    }
    if ((await tx.db.taskAttempt.count({ where: { machineId: machine.id } })) === 0) {
      await tx.db.machine.delete({ where: { id: machine.id } });
      return { id: machine.id, removed: 'deleted' as const };
    }
    await tx.db.machineToken.updateMany({ where: { machineId: machine.id, revokedAt: null }, data: { revokedAt: tx.now } });
    await tx.db.machine.update({ where: { id: machine.id }, data: { removedAt: tx.now, enabled: false } });
    return { id: machine.id, removed: 'archived' as const };
  });
}
