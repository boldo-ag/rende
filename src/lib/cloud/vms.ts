/**
 * A MÁQUINA NA NUVEM PELO PAINEL (marco 11, notas internas) — ligar, os passos da subida,
 * desligar e o que o worker vigia. Só ADMIN liga e desliga.
 *
 *   addCloudMachine        "Add machine › Cloud": confere o estoque e o teto, cria (ou traz de volta) a
 *                          máquina `CLOUD`, cria a VM (`CloudVm`) e pede ao provedor, com o comando de início
 *   cloudSetupFor          o script da VM (`/install/cloud/<código>`): o código vale uma vez e por 30 min,
 *                          e o token da máquina nasce aqui
 *   cloudStep              a VM avisa o passo (`installing`, `licensing`, `starting`, `failed`)
 *   markCloudReady         o `hello` do agente: pronta
 *   shutDownCloudMachine   "Shut down": a máquina para de pegar tarefa; o agente devolve a licença
 *   releaseRequested /
 *   licenseReleased        o `status` do agente: o pedido e a resposta
 *   cloudTick              o worker: os passos parados, a máquina parada há 15 min, o crédito da Shadeform
 *                          abaixo de US$ 5, a VM a apagar
 *
 * OS RENDERIZADORES (22/12/2026, etapa 6): o admin escolhe os que a VM instala (`renderers.ts`). Sem o Cinema
 * 4D, a VM não pega licença da Maxon (`CloudVm.maxonLicense`): a subida tem 3 passos, e não há o que devolver.
 *
 * As nuvens (`CloudSet`: a Massed e a Shadeform, as que o `.env` tem) chegam como argumento: o teste passa uma de
 * mentira. A VM nasce no provedor que o admin escolheu e fica com ele (`CloudVm.provider`) até ser apagada.
 */

import { createHash, randomBytes } from 'node:crypto';

import { z } from 'zod';

import type { AgentCtx } from '@/lib/agent/context';
import { mintMachineToken } from '@/lib/agent/token';
import { requireMachineAdmin } from '@/lib/auth/permissions';
import { parseInput, runInTx } from '@/lib/command';
import { requireUser, type Ctx } from '@/lib/ctx';
import type { CloudVmStatus } from '@/lib/db/types';
import { ConflictError, NotFoundError } from '@/lib/errors';
import { ago } from '@/lib/jobs/labels';
import type { OutgoingMail } from '@/lib/notify/mailer';
import { DEFAULT_RECIPE } from '@/lib/recipes/ids';
import { RecipeId } from '@/lib/recipes/schema';
import { startOfToday } from '@/lib/timezone';

import { CLOUD_NAMES, cloudCatalog, findOffer, formatUsd, IDLE_MINUTES, suggestCloudName, vmCostCents, type CloudModel } from './catalog';
import { CLOUD_PROVIDER_LABEL, CLOUD_PROVIDERS, CloudProviderError, instanceNameFor, isCloudProviderName, pickCloud, type CloudProviderName, type CloudSet } from './provider';
import { installableRenderers, installLabel, type CloudRenderer } from './renderers';
import { cloudBootCommand, cloudSetupScript, type RendererInstall } from './setup-script';

/** As VMs que existem no provedor (custam). */
export const LIVE_STATUSES: readonly CloudVmStatus[] = ['CREATING', 'INSTALLING', 'LICENSING', 'STARTING', 'READY', 'STOPPING', 'DELETING'];
/** A subida, antes do agente. */
const SETUP_STATUSES: readonly CloudVmStatus[] = ['CREATING', 'INSTALLING', 'LICENSING', 'STARTING'];

/** Quanto o código do script vale. */
export const SETUP_CODE_MINUTES = 30;
/** Passo da subida parado há isto: a VM é apagada. */
export const SETUP_STALL_MINUTES = 15;
/**
 * A criação ganha mais (29/10/2026): na Shadeform, a VM leva até ~10 min para ficar ativa (a primeira, 9 min)
 * antes de o script poder avisar o primeiro passo. Cabe no código do script (`SETUP_CODE_MINUTES`).
 */
export const CREATE_STALL_MINUTES = 25;
/** "When idle for 15 min" (`catalog.ts`, que o formulário também lê). */
export { IDLE_MINUTES } from './catalog';
/** O agente tem isto para devolver a licença; depois a VM é apagada mesmo assim. */
export const RELEASE_MINUTES = 5;
/**
 * O crédito mínimo de quem é pré-pago (a Shadeform), em centavos. Abaixo dele, o worker desliga as VMs desse
 * provedor pelo caminho de sempre (o agente devolve a licença, depois a VM é apagada). Em 19/11/2026 o saldo
 * chegou a zero, a Shadeform apagou as VMs sem aviso e as licenças da Maxon ficaram presas nelas. US$ 5 é
 * também o mínimo que ela pede para ligar uma VM.
 */
export const CREDIT_MIN_CENTS = 500;
/** O teto padrão de VMs ligadas ao mesmo tempo (`RENDE_CLOUD_MAX_MACHINES`). */
export const DEFAULT_CLOUD_MAX = 3;

type Env = Readonly<Record<string, string | undefined>>;

export function cloudMaxMachines(env: Env = process.env): number {
  const value = Number(env['RENDE_CLOUD_MAX_MACHINES']);
  return Number.isSafeInteger(value) && value >= 0 ? value : DEFAULT_CLOUD_MAX;
}

function maxonLogin(env: Env): { readonly email: string; readonly password: string } | null {
  const email = env['MAXON_EMAIL']?.trim();
  const password = env['MAXON_PASSWORD'];
  return email === undefined || email === '' || password === undefined || password === '' ? null : { email, password };
}

/** O endereço público do Rende (`AUTH_URL`), que a VM chama. */
function publicServer(env: Env): string {
  return new URL(env['AUTH_URL']?.trim() || 'http://localhost:3005').origin;
}

export function hashSetupCode(code: string): string {
  return createHash('sha256').update(code, 'utf8').digest('hex');
}

// ─────────────────────────────── O formulário ───────────────────────────────

export interface CloudOptions {
  /** Sem a chave da nuvem (ou sem o login da Maxon) no servidor: o motivo, e nada para escolher. */
  readonly unavailable: string | null;
  readonly models: readonly CloudModel[];
  /** Os provedores que o servidor tem, na ordem da tela (30/10/2026), e o das placas acima. */
  readonly providers: readonly { readonly name: CloudProviderName; readonly label: string }[];
  readonly provider: CloudProviderName | null;
  /** Os renderizadores que a VM pode instalar (etapa 6), o Redshift primeiro. */
  readonly renderers: readonly CloudRenderer[];
  readonly suggestedName: string;
  readonly live: number;
  readonly max: number;
}

/** Os nomes já usados (o que não pode ser sugerido): toda máquina, menos as da nuvem sem VM ligada. */
export async function takenNames(ctx: Ctx): Promise<Set<string>> {
  const machines = await ctx.db.machine.findMany({
    where: { name: { in: [...CLOUD_NAMES] } },
    select: { name: true, kind: true, removedAt: true, cloudVms: { where: { status: { in: [...LIVE_STATUSES] } }, select: { id: true } } },
  });
  return new Set(machines.filter((machine) => machine.removedAt === null && (machine.kind !== 'CLOUD' || machine.cloudVms.length > 0)).map((machine) => machine.name.toUpperCase()));
}

/** As placas de um provedor (`wanted`: `massed` ou `shadeform`; sem ele, ou sem a chave dele, o padrão). */
export async function cloudOptions(ctx: Ctx, clouds: CloudSet, env: Env = process.env, wanted: string | null = null): Promise<CloudOptions> {
  requireMachineAdmin(ctx.user);
  const live = await ctx.db.cloudVm.count({ where: { status: { in: [...LIVE_STATUSES] } } });
  const cloud = pickCloud(clouds, wanted);
  const providers = CLOUD_PROVIDERS.filter((name) => clouds[name] !== undefined).map((name) => ({ name, label: CLOUD_PROVIDER_LABEL[name] ?? name }));
  // Sem o login da Maxon no servidor, só os que não precisam dele.
  const login = maxonLogin(env) !== null;
  const renderers = (await installableRenderers(ctx.db)).filter((item) => login || !item.maxonLicense).map(({ id, name, maxonLicense }): CloudRenderer => ({ id, name, maxonLicense }));
  const base = { renderers, suggestedName: suggestCloudName(await takenNames(ctx)), live, max: cloudMaxMachines(env), providers, provider: cloud?.name ?? null };
  if (cloud === undefined) return { ...base, unavailable: 'Cloud machines are not set up on this server (MASSED_API_KEY or SHADEFORM_API_KEY).', models: [] };
  if (renderers.length === 0) return { ...base, unavailable: 'The Maxon login of the farm is not set on this server (MAXON_EMAIL, MAXON_PASSWORD).', models: [] };
  try {
    return { ...base, unavailable: null, models: cloudCatalog(await cloud.inventory()) };
  } catch (error) {
    return { ...base, unavailable: error instanceof Error ? error.message : String(error), models: [] };
  }
}

// ─────────────────────────────── Ligar ───────────────────────────────

export const AddCloudMachineInput = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Give the machine a name.')
    .max(40)
    .regex(/^[A-Za-z0-9][A-Za-z0-9-]*$/u, 'Use letters, numbers and dashes, like CLOUD-01.'),
  product: z.string().trim().min(1).max(80),
  /** Sem ele, o padrão (`pickCloud`). */
  provider: z.enum(['massed', 'shadeform']).optional(),
  idleShutdown: z.boolean().default(true),
  /** Os renderizadores a instalar (etapa 6): os ids das receitas. Padrão: o Cinema 4D com o Redshift. */
  recipes: z.array(RecipeId).min(1, 'Pick at least one renderer.').max(10).default([DEFAULT_RECIPE]),
});
export type AddCloudMachineInput = z.input<typeof AddCloudMachineInput>;

export interface AddedCloudMachine {
  readonly machineId: string;
  readonly vmId: string;
  readonly name: string;
}

export async function addCloudMachine(ctx: Ctx, clouds: CloudSet, input: unknown, env: Env = process.env): Promise<AddedCloudMachine> {
  const data = parseInput(AddCloudMachineInput, input);
  const actor = requireUser(ctx);
  requireMachineAdmin(actor);
  const cloud = data.provider === undefined ? pickCloud(clouds) : clouds[data.provider];
  if (cloud === undefined) {
    const what = data.provider === undefined ? 'Cloud machines are' : `${CLOUD_PROVIDER_LABEL[data.provider]} is`;
    throw new ConflictError('CLOUD_NOT_SET_UP', `${what} not set up on this server.`, { hint: 'Put MASSED_API_KEY or SHADEFORM_API_KEY in the server .env.' });
  }
  const cloudLabel = CLOUD_PROVIDER_LABEL[cloud.name] ?? 'The cloud';
  const recipes = [...new Set(data.recipes)];
  const installable = new Map((await installableRenderers(ctx.db)).map((item) => [item.id, item]));
  const chosen = recipes.map((id) => {
    const item = installable.get(id);
    if (item === undefined) throw new ConflictError('CLOUD_RENDERER', `"${id}" cannot be installed on a cloud machine.`, { hint: 'It must be on (not OFF) and have install.linux in its recipe.' });
    return item;
  });
  const maxonLicense = chosen.some((item) => item.maxonLicense);
  if (maxonLicense && maxonLogin(env) === null) throw new ConflictError('MAXON_LOGIN_MISSING', 'The Maxon login of the farm is not set on this server.', { hint: 'Put MAXON_EMAIL and MAXON_PASSWORD in the server .env.' });
  const max = cloudMaxMachines(env);
  if ((await ctx.db.cloudVm.count({ where: { status: { in: [...LIVE_STATUSES] } } })) >= max) {
    throw new ConflictError('CLOUD_LIMIT', `There are already ${max} cloud machines on.`, { hint: 'Shut one down first (or raise RENDE_CLOUD_MAX_MACHINES).' });
  }
  const offer = findOffer(await cloud.inventory(), data.product);
  if (offer === null) throw new ConflictError('CLOUD_PRODUCT_UNKNOWN', `${data.product} is not one of the GPUs Rende offers.`);
  if (offer.available === 0) throw new ConflictError('CLOUD_OUT_OF_STOCK', `${cloudLabel} has no ${offer.label} free right now.`, { hint: 'Pick another GPU or fewer GPUs.' });

  const code = randomBytes(32).toString('base64url');
  const name = data.name.toUpperCase();
  const created = await runInTx(ctx, async (tx) => {
    const existing = await tx.db.machine.findFirst({
      where: { name: { equals: name, mode: 'insensitive' } },
      select: { id: true, name: true, kind: true, removedAt: true, cloudVms: { where: { status: { in: [...LIVE_STATUSES] } }, select: { id: true } } },
    });
    let machine: { id: string; name: string };
    if (existing === null) {
      machine = await tx.db.machine.create({ data: { name, kind: 'CLOUD', enabled: true, createdAt: tx.now }, select: { id: true, name: true } });
    } else if (existing.removedAt !== null || (existing.kind === 'CLOUD' && existing.cloudVms.length === 0)) {
      // A apagada com histórico, ou a da nuvem desligada: volta, com o nome e as horas dela.
      machine = await tx.db.machine.update({ where: { id: existing.id }, data: { removedAt: null, kind: 'CLOUD', enabled: true }, select: { id: true, name: true } });
    } else if (existing.kind === 'CLOUD') {
      throw new ConflictError('CLOUD_MACHINE_ON', `${existing.name} is already on.`, { hint: 'Pick another name.' });
    } else {
      throw new ConflictError('MACHINE_NAME_TAKEN', `There is already a machine named ${existing.name}.`, { hint: 'Pick another name.' });
    }
    // A VM é nova: o que o agente da última disse (o C4D, o Redshift) não vale mais.
    await tx.db.machine.update({ where: { id: machine.id }, data: { c4dVersion: null, redshiftVersion: null } });
    // Os switches (etapa 6): os escolhidos ligados; o Redshift que ela não tem, desligado — a fila e os urgentes
    // não contam com as placas dela (`runsRedshift`).
    for (const recipeId of new Set([DEFAULT_RECIPE, ...recipes])) {
      const enabled = recipes.includes(recipeId);
      await tx.db.machineRecipe.upsert({ where: { machineId_recipeId: { machineId: machine.id, recipeId } }, create: { machineId: machine.id, recipeId, enabled, seenAt: null }, update: { enabled, seenAt: null } });
    }
    // O token de antes não vale mais: o desta VM nasce quando ela busca o script.
    await tx.db.machineToken.updateMany({ where: { machineId: machine.id, revokedAt: null }, data: { revokedAt: tx.now } });
    const vm = await tx.db.cloudVm.create({
      data: {
        machineId: machine.id,
        provider: cloud.name,
        product: offer.product,
        label: offer.label,
        gpuCount: offer.gpus,
        centsPerHour: offer.cents,
        idleShutdown: data.idleShutdown,
        recipes,
        maxonLicense,
        setupCodeHash: hashSetupCode(code),
        stepAt: tx.now,
        createdById: actor.id,
        createdAt: tx.now,
      },
      select: { id: true },
    });
    return { machine, vmId: vm.id };
  });

  try {
    const instanceId = await cloud.launch({ product: offer.product, name: instanceNameFor(created.machine.name), command: cloudBootCommand(publicServer(env), code), maxCents: offer.cents });
    await ctx.db.cloudVm.update({ where: { id: created.vmId }, data: { instanceId } });
  } catch (error) {
    const message = error instanceof CloudProviderError ? error.message : `The cloud did not create the VM (${error instanceof Error ? error.message : String(error)}).`;
    await ctx.db.cloudVm.update({ where: { id: created.vmId }, data: { status: 'OFF', failure: message, terminatedAt: ctx.now, setupCodeHash: null } });
    await ctx.db.machine.update({ where: { id: created.machine.id }, data: { enabled: false } });
    throw new ConflictError('CLOUD_LAUNCH_FAILED', message);
  }
  return { machineId: created.machine.id, vmId: created.vmId, name: created.machine.name };
}

// ─────────────────────────────── O script da VM ───────────────────────────────

/**
 * O script de montar a VM, para quem tem o código (`GET /install/cloud/<código>`, público). O código vale
 * uma vez e por 30 min, e só para a VM que ainda está nascendo. `null`: nada (a rota responde 404).
 */
export async function cloudSetupFor(ctx: Ctx, code: string, env: Env = process.env): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{20,100}$/u.test(code)) return null;
  const login = maxonLogin(env);
  const since = new Date(ctx.now.getTime() - SETUP_CODE_MINUTES * 60_000);
  return runInTx(ctx, async (tx) => {
    const vm = await tx.db.cloudVm.findUnique({ where: { setupCodeHash: hashSetupCode(code) }, select: { id: true, machineId: true, status: true, setupCodeUsedAt: true, createdAt: true, recipes: true, maxonLicense: true } });
    if (vm === null || vm.setupCodeUsedAt !== null || vm.status !== 'CREATING' || vm.createdAt < since) return null;
    if (vm.maxonLicense && login === null) return null;
    const installs = (await installableRenderers(tx.db, vm.recipes)).flatMap((item): RendererInstall[] => (item.install === null ? [] : [item.install]));
    const used = await tx.db.cloudVm.updateMany({ where: { id: vm.id, setupCodeUsedAt: null }, data: { setupCodeUsedAt: tx.now } });
    if (used.count === 0) return null;
    await tx.db.machineToken.updateMany({ where: { machineId: vm.machineId, revokedAt: null }, data: { revokedAt: tx.now } });
    const minted = mintMachineToken();
    await tx.db.machineToken.create({ data: { machineId: vm.machineId, hash: minted.hash, prefix: minted.prefix, expiresAt: null, createdAt: tx.now } });
    return cloudSetupScript({ server: publicServer(env), token: minted.token, maxon: vm.maxonLicense ? login : null, installs });
  });
}

// ─────────────────────────────── Os passos ───────────────────────────────

export const CloudStepInput = z.object({
  step: z.enum(['installing', 'licensing', 'starting', 'failed']),
  message: z.string().max(300).default(''),
});

const STEP_STATUS = { installing: 'INSTALLING', licensing: 'LICENSING', starting: 'STARTING' } as const;
const STEP_FIELD = { installing: 'installingAt', licensing: 'licensingAt', starting: 'startingAt' } as const;
const SETUP_ORDER: readonly CloudVmStatus[] = ['CREATING', 'INSTALLING', 'LICENSING', 'STARTING', 'READY'];

/** A VM ainda viva da máquina (só pode haver uma). */
async function liveVm(ctx: Ctx, machineId: string) {
  return ctx.db.cloudVm.findFirst({ where: { machineId, status: { in: [...LIVE_STATUSES] } }, orderBy: { createdAt: 'desc' } });
}

/** A VM avisa o passo da subida (`POST /api/agent/cloud/step`, com o token da máquina). */
export async function cloudStep(ctx: AgentCtx, input: unknown): Promise<{ readonly ok: true }> {
  const data = parseInput(CloudStepInput, input);
  const vm = await liveVm(ctx, ctx.user.id);
  if (vm === null || !SETUP_STATUSES.includes(vm.status)) return { ok: true };
  if (data.step === 'failed') {
    const message = data.message.trim() === '' ? 'The setup failed.' : data.message.trim();
    await failVm(ctx, vm.id, vm.machineId, message);
    return { ok: true };
  }
  const status = STEP_STATUS[data.step];
  // O mesmo passo de novo (cada renderizador avisa quando começa a instalar, etapa 6): a subida está viva.
  if (status === vm.status) {
    await ctx.db.cloudVm.update({ where: { id: vm.id }, data: { stepAt: ctx.now } });
    return { ok: true };
  }
  // Só para a frente: um aviso repetido ou atrasado não volta o passo.
  if (SETUP_ORDER.indexOf(status) <= SETUP_ORDER.indexOf(vm.status)) return { ok: true };
  await ctx.db.cloudVm.update({ where: { id: vm.id }, data: { status, [STEP_FIELD[data.step]]: ctx.now, stepAt: ctx.now } });
  return { ok: true };
}

/** Deu errado na subida: a máquina para, e o worker apaga a VM (e manda o email). */
async function failVm(ctx: Ctx, vmId: string, machineId: string, message: string): Promise<void> {
  await ctx.db.cloudVm.update({ where: { id: vmId }, data: { status: 'DELETING', failure: message, stopRequestedAt: ctx.now, stopReason: 'failed', stepAt: ctx.now } });
  await ctx.db.machine.update({ where: { id: machineId }, data: { enabled: false } });
}

/** O `hello` do agente de uma máquina da nuvem: a VM está pronta. */
export async function markCloudReady(ctx: Ctx, machineId: string): Promise<void> {
  await ctx.db.cloudVm.updateMany({ where: { machineId, status: { in: [...SETUP_STATUSES] } }, data: { status: 'READY', readyAt: ctx.now, stepAt: ctx.now } });
}

// ─────────────────────────────── Desligar ───────────────────────────────

export const ShutDownCloudInput = z.object({ machineId: z.string().trim().min(1).max(64) });

/**
 * "Shut down" (ou "Cancel and shut down" na subida). Com o agente no ar (STARTING, READY): ele para tudo,
 * devolve a licença e conta (STOPPING); o worker apaga a VM depois. Antes do agente: a VM é apagada direto.
 */
export async function shutDownCloudMachine(ctx: Ctx, input: unknown): Promise<{ readonly id: string; readonly status: CloudVmStatus }> {
  const data = parseInput(ShutDownCloudInput, input);
  requireMachineAdmin(ctx.user);
  const vm = await liveVm(ctx, data.machineId);
  if (vm === null) throw new NotFoundError('Cloud machine', data.machineId, { hint: 'It is already off.' });
  if (vm.status === 'STOPPING' || vm.status === 'DELETING') return { id: vm.machineId, status: vm.status };
  const agentUp = vm.status === 'STARTING' || vm.status === 'READY';
  const status: CloudVmStatus = agentUp ? 'STOPPING' : 'DELETING';
  await ctx.db.cloudVm.update({ where: { id: vm.id }, data: { status, stopRequestedAt: ctx.now, stopReason: 'admin', stepAt: ctx.now } });
  await ctx.db.machine.update({ where: { id: vm.machineId }, data: { enabled: false } });
  return { id: vm.machineId, status };
}

/** O `status` do agente: devolver a licença agora? */
export async function releaseRequested(ctx: AgentCtx): Promise<boolean> {
  return (await ctx.db.cloudVm.count({ where: { machineId: ctx.user.id, status: 'STOPPING' } })) > 0;
}

/** O agente contou que devolveu a licença (ou que não conseguiu): o worker apaga a VM. */
export async function licenseReleased(ctx: AgentCtx, released: { readonly ok: boolean; readonly message: string | null }): Promise<void> {
  const vm = await ctx.db.cloudVm.findFirst({ where: { machineId: ctx.user.id, status: 'STOPPING' }, select: { id: true, maxonLicense: true } });
  if (vm === null) return;
  await ctx.db.cloudVm.update({
    where: { id: vm.id },
    // Sem o Cinema 4D (etapa 6), não há licença para ficar presa: o agente só parou.
    data: released.ok || !vm.maxonLicense
      ? { status: 'DELETING', licenseReleasedAt: ctx.now, stepAt: ctx.now }
      : { status: 'DELETING', stepAt: ctx.now, failure: `The Maxon license may still be on this VM: ${released.message ?? 'mx1 license release failed'}. Use Transfer in the Maxon portal.` },
  });
}

// ─────────────────────────────── O worker ───────────────────────────────

export interface CloudAlert {
  readonly vmId: string;
  readonly machine: string;
  readonly label: string;
  readonly message: string;
  readonly cost: string;
}

export interface CloudRound {
  readonly stopped: readonly string[];
  /** Desligadas porque o crédito do provedor ficou abaixo de `CREDIT_MIN_CENTS`. */
  readonly outOfCredit: readonly string[];
  readonly deleted: readonly string[];
  readonly errors: readonly string[];
  /** O que precisa de email (a falha na subida, a licença que pode ter ficado presa). */
  readonly alerts: readonly CloudAlert[];
}

/** Uma volta do worker sobre as VMs vivas. Nunca lança por causa de uma VM só: o erro vai em `errors`. */
export async function cloudTick(ctx: Ctx, clouds: CloudSet): Promise<CloudRound> {
  const stopped: string[] = [];
  const outOfCredit: string[] = [];
  const deleted: string[] = [];
  const errors: string[] = [];
  const vms = await ctx.db.cloudVm.findMany({
    where: { status: { in: [...LIVE_STATUSES] } },
    orderBy: { createdAt: 'asc' },
    include: { machine: { select: { id: true, name: true } } },
  });
  const now = ctx.now.getTime();
  const leaving = (status: CloudVmStatus): boolean => status === 'STOPPING' || status === 'DELETING';
  // O crédito acabando (20/11/2026): só pergunta o saldo a quem tem VM que ainda não está saindo.
  const broke = new Set<string>();
  for (const provider of CLOUD_PROVIDERS) {
    const cloud = clouds[provider];
    if (cloud?.balanceCents === undefined || !vms.some((vm) => vm.provider === provider && !leaving(vm.status))) continue;
    try {
      if ((await cloud.balanceCents()) < CREDIT_MIN_CENTS) broke.add(provider);
    } catch (error) {
      errors.push(`${CLOUD_PROVIDER_LABEL[provider] ?? provider}: could not read the balance (${error instanceof Error ? error.message : String(error)})`);
    }
  }
  for (const vm of vms) {
    const name = vm.machine.name;
    try {
      // Sem crédito: desliga como o "Shut down" do admin, para a licença voltar antes de o provedor apagar a VM.
      if (broke.has(vm.provider) && !leaving(vm.status)) {
        const agentUp = vm.status === 'STARTING' || vm.status === 'READY';
        vm.status = agentUp ? 'STOPPING' : 'DELETING';
        await ctx.db.cloudVm.update({ where: { id: vm.id }, data: { status: vm.status, stopRequestedAt: ctx.now, stopReason: 'credit', stepAt: ctx.now } });
        await ctx.db.machine.update({ where: { id: vm.machineId }, data: { enabled: false } });
        outOfCredit.push(name);
        if (agentUp) continue;
      }
      // A subida parada: apaga.
      const stallMinutes = vm.status === 'CREATING' ? CREATE_STALL_MINUTES : SETUP_STALL_MINUTES;
      if (SETUP_STATUSES.includes(vm.status) && now - vm.stepAt.getTime() > stallMinutes * 60_000) {
        const at = vm.status === 'CREATING' ? 'creating the VM' : vm.status === 'INSTALLING' ? (vm.maxonLicense ? 'installing Cinema 4D' : 'installing the renderers') : vm.status === 'LICENSING' ? 'activating the Maxon license' : 'starting the agent';
        const license = vm.maxonLicense && (vm.status === 'LICENSING' || vm.status === 'STARTING') ? ' The Maxon license may still be on it: check Transfer in the Maxon portal.' : '';
        await failVm(ctx, vm.id, vm.machineId, `The setup stopped while ${at} (nothing new in ${stallMinutes} minutes).${license}`);
        vm.status = 'DELETING';
      }
      // Parada há `IDLE_MINUTES`: desliga.
      if (vm.status === 'READY' && vm.idleShutdown) {
        const running = await ctx.db.task.count({ where: { machineId: vm.machineId, status: 'RUNNING' } });
        if (running === 0) {
          const last = await ctx.db.taskAttempt.findFirst({ where: { machineId: vm.machineId, finishedAt: { not: null } }, orderBy: { finishedAt: 'desc' }, select: { finishedAt: true } });
          const since = Math.max(vm.readyAt?.getTime() ?? vm.createdAt.getTime(), last?.finishedAt?.getTime() ?? 0);
          if (now - since > IDLE_MINUTES * 60_000) {
            await ctx.db.cloudVm.update({ where: { id: vm.id }, data: { status: 'STOPPING', stopRequestedAt: ctx.now, stopReason: 'idle', stepAt: ctx.now } });
            await ctx.db.machine.update({ where: { id: vm.machineId }, data: { enabled: false } });
            stopped.push(name);
            continue;
          }
        }
      }
      // O agente não devolveu a licença a tempo: apaga mesmo assim.
      if (vm.status === 'STOPPING' && now - (vm.stopRequestedAt ?? vm.stepAt).getTime() > RELEASE_MINUTES * 60_000) {
        await ctx.db.cloudVm.update({
          where: { id: vm.id },
          data: vm.maxonLicense
            ? { status: 'DELETING', stepAt: ctx.now, failure: `${name} did not give the Maxon license back in ${RELEASE_MINUTES} minutes, so the VM was deleted anyway. The license may still be on it: use Transfer in the Maxon portal.` }
            : { status: 'DELETING', stepAt: ctx.now },
        });
        vm.status = 'DELETING';
      }
      // Cada VM pelo provedor em que nasceu (30/10/2026: as duas nuvens juntas).
      const cloud = isCloudProviderName(vm.provider) ? clouds[vm.provider] : undefined;
      if (cloud === undefined) {
        errors.push(`${name}: its VM is on ${CLOUD_PROVIDER_LABEL[vm.provider] ?? vm.provider}, which is not set up on this server.`);
        continue;
      }
      if (vm.status === 'DELETING') {
        if (vm.instanceId !== null) await cloud.terminate(vm.instanceId);
        await ctx.db.cloudVm.update({ where: { id: vm.id }, data: { status: 'OFF', terminatedAt: ctx.now, setupCodeHash: null } });
        await ctx.db.machine.update({ where: { id: vm.machineId }, data: { enabled: false } });
        await ctx.db.machineToken.updateMany({ where: { machineId: vm.machineId, revokedAt: null }, data: { revokedAt: ctx.now } });
        deleted.push(name);
        continue;
      }
      // A VM ainda existe no provedor? O endereço e a região, na primeira vez.
      if (vm.instanceId !== null) {
        const instance = await cloud.instance(vm.instanceId);
        if (instance === null) {
          await ctx.db.cloudVm.update({ where: { id: vm.id }, data: { status: 'OFF', terminatedAt: ctx.now, setupCodeHash: null, failure: vm.failure ?? 'The VM was deleted outside Rende.' } });
          await ctx.db.machine.update({ where: { id: vm.machineId }, data: { enabled: false } });
          deleted.push(name);
          continue;
        }
        if (instance.ip !== vm.ip || instance.region !== vm.region) await ctx.db.cloudVm.update({ where: { id: vm.id }, data: { ip: instance.ip, region: instance.region } });
      }
    } catch (error) {
      errors.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const failed = await ctx.db.cloudVm.findMany({
    where: { failure: { not: null }, alertedAt: null },
    include: { machine: { select: { name: true } } },
  });
  const alerts = failed.map((vm) => ({ vmId: vm.id, machine: vm.machine.name, label: vm.label, message: vm.failure ?? '', cost: formatUsd(vmCostCents(vm, ctx.now)) }));
  return { stopped, outOfCredit, deleted, errors, alerts };
}

export async function markCloudAlerted(ctx: Ctx, alerts: readonly CloudAlert[]): Promise<void> {
  if (alerts.length === 0) return;
  await ctx.db.cloudVm.updateMany({ where: { id: { in: alerts.map((alert) => alert.vmId) } }, data: { alertedAt: ctx.now } });
}

function escapeHtml(text: string): string {
  return text.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/"/gu, '&quot;');
}

/** O email do que deu errado na nuvem, em inglês como o resto do Rende. */
export function cloudAlertMail(alerts: readonly CloudAlert[], to: readonly string[], appUrl: string): OutgoingMail {
  const one = alerts.length === 1 ? alerts[0] : undefined;
  const subject = one === undefined ? `Rende: ${alerts.length} cloud machines need a look` : `Rende: ${one.machine} needs a look`;
  const lines = alerts.map((alert) => `${alert.machine} (${alert.label}, ${alert.cost}): ${alert.message}`);
  const after = 'The VM is off (or being deleted), so it stopped costing.';
  const machinesUrl = `${appUrl.replace(/\/+$/u, '')}/machines`;
  const text = [...lines, '', after, '', machinesUrl].join('\n');
  const html = [
    ...lines.map((line) => `<p style="margin:0 0 6px">${escapeHtml(line)}</p>`),
    `<p style="margin:12px 0 0;color:#555">${escapeHtml(after)}</p>`,
    `<p style="margin:16px 0 0"><a href="${escapeHtml(machinesUrl)}">Open Machines in Rende</a></p>`,
  ].join('\n');
  return { to, subject, text, html };
}

// ─────────────────────────────── O que a tela lê ───────────────────────────────

const STEP_LABEL: Readonly<Record<CloudVmStatus, string>> = {
  CREATING: 'Creating the VM',
  INSTALLING: 'Installing Cinema 4D',
  LICENSING: 'Activating the license',
  STARTING: 'Starting the agent',
  READY: 'Ready',
  STOPPING: 'Giving the license back',
  DELETING: 'Deleting the VM',
  OFF: 'Off',
};

/** Os passos que mudam de nome numa VM sem o Cinema 4D (etapa 6). */
const NO_LICENSE_LABEL: Readonly<Partial<Record<CloudVmStatus, string>>> = { INSTALLING: 'Installing the renderers', STOPPING: 'Stopping the agent' };

export interface CloudVmView {
  readonly vmId: string;
  readonly status: CloudVmStatus;
  readonly live: boolean;
  /** `Setting up 2/4`, `Shutting down`, ou nulo (pronta: vale o status da máquina). */
  readonly statusLabel: string | null;
  readonly doing: string | null;
  /** `4× RTX 6000 Ada`. */
  readonly label: string;
  readonly region: string | null;
  /** `US$ 3.16/h`. */
  readonly rate: string;
  /** `on for 2 h 10 min · US$ 8.41`, ou `was on 21 h · US$ 81.48`. */
  readonly costNote: string;
  readonly failure: string | null;
  readonly idleShutdown: boolean;
}

function hoursLabel(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

export function cloudVmView(
  vm: {
    readonly id: string;
    readonly status: CloudVmStatus;
    readonly label: string;
    readonly region: string | null;
    readonly centsPerHour: number;
    readonly createdAt: Date;
    readonly terminatedAt: Date | null;
    readonly failure: string | null;
    readonly idleShutdown: boolean;
    readonly maxonLicense: boolean;
  },
  now: Date,
): CloudVmView {
  const live = LIVE_STATUSES.includes(vm.status);
  // Sem a licença da Maxon (etapa 6), a subida tem 3 passos.
  const setup = SETUP_STATUSES.filter((status) => vm.maxonLicense || status !== 'LICENSING');
  const step = setup.indexOf(vm.status);
  const cost = formatUsd(vmCostCents(vm, now));
  const span = hoursLabel((vm.terminatedAt ?? now).getTime() - vm.createdAt.getTime());
  return {
    vmId: vm.id,
    status: vm.status,
    live,
    statusLabel: step >= 0 ? `Setting up ${step + 1}/${setup.length}` : vm.status === 'STOPPING' || vm.status === 'DELETING' ? 'Shutting down' : vm.status === 'OFF' ? 'Off' : null,
    doing: vm.status === 'READY' ? null : vm.maxonLicense ? STEP_LABEL[vm.status] : (NO_LICENSE_LABEL[vm.status] ?? STEP_LABEL[vm.status]),
    label: vm.label,
    region: vm.region,
    rate: `${formatUsd(vm.centsPerHour)}/h`,
    costNote: live ? `on for ${span} · ${cost}` : `was on ${span} · ${cost}`,
    failure: vm.failure,
    idleShutdown: vm.idleShutdown,
  };
}

export interface CloudSummary {
  readonly machines: number;
  /** `US$ 7.04/h`. */
  readonly rate: string;
  /** O que a nuvem custou hoje (da meia-noite da farm até agora). */
  readonly today: string;
}

/** "Cloud now" no topo de Machines: as VMs vivas, o preço por hora delas e o gasto de hoje. Nulo sem nada hoje. */
export async function cloudSummary(ctx: Ctx): Promise<CloudSummary | null> {
  const dayStart = startOfToday(ctx.now);
  const vms = await ctx.db.cloudVm.findMany({
    where: { OR: [{ status: { in: [...LIVE_STATUSES] } }, { terminatedAt: { gte: dayStart } }] },
    select: { status: true, centsPerHour: true, createdAt: true, terminatedAt: true },
  });
  if (vms.length === 0) return null;
  const live = vms.filter((vm) => LIVE_STATUSES.includes(vm.status));
  const today = vms.reduce((sum, vm) => sum + vmCostCents({ ...vm, createdAt: vm.createdAt < dayStart ? dayStart : vm.createdAt }, ctx.now), 0);
  return { machines: live.length, rate: `${formatUsd(live.reduce((sum, vm) => sum + vm.centsPerHour, 0))}/h`, today: formatUsd(today) };
}

export interface CloudProgressStep {
  readonly label: string;
  readonly state: 'done' | 'doing' | 'todo';
  /** `Took 52 s`, `2 min 10 s`. */
  readonly detail: string | null;
}

export interface CloudProgress {
  readonly name: string;
  readonly status: CloudVmStatus;
  readonly label: string;
  readonly region: string | null;
  readonly rate: string;
  readonly since: string;
  readonly steps: readonly CloudProgressStep[];
  readonly failure: string | null;
  readonly ready: boolean;
  readonly off: boolean;
  /** Desligando (ou desligada): os 2 passos do fim. Nulo enquanto ninguém pediu para desligar. */
  readonly shutdown: readonly CloudProgressStep[] | null;
  /** O custo até agora (ou o total, desligada). */
  readonly cost: string;
}

function secondsLabel(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  return seconds % 60 === 0 ? `${minutes} min` : `${minutes} min ${seconds % 60} s`;
}

/** O andamento da subida, para o diálogo "Setting up" (que pergunta a cada 3 s). */
export async function cloudProgress(ctx: Ctx, vmId: string): Promise<CloudProgress> {
  requireMachineAdmin(ctx.user);
  const vm = await ctx.db.cloudVm.findUnique({ where: { id: vmId }, include: { machine: { select: { name: true } } } });
  if (vm === null) throw new NotFoundError('Cloud machine', vmId);
  const where = CLOUD_PROVIDER_LABEL[vm.provider] ?? vm.provider;
  const named = await ctx.db.recipe.findMany({ where: { id: { in: vm.recipes } }, select: { id: true, name: true } });
  const renderers = vm.recipes.map((id): CloudRenderer => ({ id, name: named.find((row) => row.id === id)?.name ?? id, maxonLicense: false }));
  const marks: ReadonlyArray<{ readonly label: string; readonly start: Date | null; readonly end: Date | null }> = [
    { label: `Creating the VM on ${where}`, start: vm.createdAt, end: vm.installingAt },
    { label: `Installing ${installLabel(renderers)}`, start: vm.installingAt, end: vm.licensingAt ?? vm.startingAt },
    ...(vm.maxonLicense ? [{ label: 'Activating the Maxon license', start: vm.licensingAt, end: vm.startingAt }] : []),
    { label: 'Starting the agent', start: vm.startingAt, end: vm.readyAt },
  ];
  const stopped = vm.status === 'STOPPING' || vm.status === 'DELETING' || vm.status === 'OFF';
  const steps = marks.map((mark): CloudProgressStep => {
    if (mark.start !== null && mark.end !== null) return { label: mark.label, state: 'done', detail: `Took ${secondsLabel(mark.end.getTime() - mark.start.getTime())}` };
    if (mark.start !== null && !stopped) return { label: mark.label, state: 'doing', detail: secondsLabel(ctx.now.getTime() - mark.start.getTime()) };
    return { label: mark.label, state: 'todo', detail: null };
  });
  const releasing: CloudProgressStep =
    vm.status === 'STOPPING'
      ? { label: vm.maxonLicense ? 'Stopping the agent and giving the Maxon license back' : 'Stopping the agent', state: 'doing', detail: secondsLabel(ctx.now.getTime() - (vm.stopRequestedAt ?? vm.stepAt).getTime()) }
      : vm.licenseReleasedAt !== null
        ? { label: vm.maxonLicense ? 'Agent stopped, Maxon license given back' : 'Agent stopped', state: 'done', detail: `Took ${secondsLabel(vm.licenseReleasedAt.getTime() - (vm.stopRequestedAt ?? vm.licenseReleasedAt).getTime())}` }
        : !vm.maxonLicense
          ? { label: 'No Maxon license on this machine', state: 'done', detail: null }
          : // O script que falhou devolve a que pegou (ou não pegou nenhuma: "No free Maxon license"); só a frase
            // de licença presa manda olhar o portal.
            vm.licensingAt === null || (vm.stopReason === 'failed' && vm.failure?.includes('license may still') !== true)
          ? { label: 'No Maxon license to give back', state: 'done', detail: null }
          : { label: 'The Maxon license did not come back', state: 'todo', detail: 'Check Transfer in the Maxon portal' };
  const deleting: CloudProgressStep =
    vm.status === 'OFF'
      ? { label: `VM deleted on ${where}`, state: 'done', detail: null }
      : vm.status === 'DELETING'
        ? { label: `Deleting the VM on ${where}`, state: 'doing', detail: null }
        : { label: `Deleting the VM on ${where}`, state: 'todo', detail: null };
  return {
    name: vm.machine.name,
    status: vm.status,
    label: vm.label,
    region: vm.region,
    rate: `${formatUsd(vm.centsPerHour)}/h`,
    since: ago(vm.createdAt, ctx.now),
    steps,
    failure: vm.failure,
    ready: vm.status === 'READY',
    off: vm.status === 'OFF',
    shutdown: vm.stopRequestedAt === null && vm.status !== 'OFF' ? null : [releasing, deleting],
    cost: formatUsd(vmCostCents(vm, ctx.now)),
  };
}
