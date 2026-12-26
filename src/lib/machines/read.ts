/**
 * O QUE A TELA DE MÁQUINAS LÊ (`/machines`), já no formato da tela. Todo mundo logado vê; só ADMIN
 * mexe (`canManage`). O status é derivado (`status.ts`), com o aluguel que vale (`timing.ts`).
 */

import { agentTiming, type AgentTiming } from '@/lib/agent/timing';
import { CLOUD_PROVIDER_LABEL } from '@/lib/cloud/provider';
import { cloudSummary, cloudVmView, type CloudSummary, type CloudVmView } from '@/lib/cloud/vms';
import { can, canSeeJob, canSwitchMachine } from '@/lib/auth/permissions';
import { requireUser, type Ctx } from '@/lib/ctx';
import type { MachineKind } from '@/lib/db/types';
import { APP_VERSION } from '@/lib/health';
import { ago, type Tone } from '@/lib/jobs/labels';
import { frameRangeLabel } from '@/lib/jobs/tasks';

import { SELF_UPDATING_OS } from './commands';
import { MACHINE_STATUS_LABEL, MACHINE_STATUS_TONE, machineStatus } from './status';

const KIND_LABEL: Readonly<Record<MachineKind, string>> = { TOWER: 'Tower', CLOUD: 'Cloud', MAC: 'Mac' };

export interface MachineRow {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly statusLabel: string;
  readonly tone: Tone;
  /**
   * O que ela está fazendo: o job e os frames (`#12 · frames 21-30`). Com um probe ao lado do render
   * (marco 5), o render vem primeiro e o probe vai junto (`… · reading #14`). Com duas pistas (0.8.0),
   * os dois renders, na ordem dos frames (`#12 · frames 1-10 · frames 11-20`, ou `… · #13 · frames
   * 1-10` quando são jobs diferentes).
   */
  readonly doing: { readonly jobNumber: number | null; readonly label: string } | null;
  /** `2 × RTX 4090`, ou os nomes quando são placas diferentes. */
  readonly gpus: string;
  readonly agentVersion: string;
  readonly c4dVersion: string;
  readonly lastSeen: string;
  /** "Takes jobs". */
  readonly enabled: boolean;
  /** Marco 7: quem aluga a máquina (nulo: da empresa), e se ela é de quem olha. */
  readonly owner: { readonly id: string; readonly name: string } | null;
  readonly mine: boolean;
  /** "Acme available" (nulo: máquina da empresa, que sempre aceita). */
  readonly companyAvailable: boolean | null;
  /** Quem olha pode virar cada switch para o outro lado (`canSwitchMachine`). */
  readonly canSwitchTakes: boolean;
  readonly canSwitchCompany: boolean;
  /** Token novo: o admin, ou o dono. */
  readonly canToken: boolean;
  /** R$ por placa por hora (só o admin e o dono veem), ou nulo. */
  readonly gpuHourRate: number | null;
  /**
   * "Update agent" (marco 8, só o admin, Windows e Linux): `pending` — pedido e ainda não reiniciou;
   * `available` — a versão do agente não é a do servidor. Nulo: quem olha não pode, ou o sistema não deixa.
   */
  readonly update: { readonly pending: boolean; readonly available: boolean } | null;
  /**
   * A máquina da nuvem (marco 11): a VM de agora (ou a última), com o passo, o preço e o custo. Nulo nas
   * torres e no Mac. Só o admin vê o custo.
   */
  readonly cloud: CloudVmView | null;
  /** "Shut down" (só admin, a da nuvem com a VM ligada e ainda não desligando). */
  readonly canShutDown: boolean;
  /**
   * "Turn on" (16/10/2026, só admin): a da nuvem sem VM ligada liga de novo, com a placa e o "Shut it down"
   * da última vez (`lastProduct` nulo: nunca ligou pelo painel), no provedor da última vez.
   */
  readonly turnOn: { readonly lastProduct: string | null; readonly lastProvider: string | null; readonly idleShutdown: boolean; readonly lastRecipes: readonly string[] } | null;
}

export interface MachineList {
  readonly rows: readonly MachineRow[];
  readonly canManage: boolean;
  /** As pessoas que podem alugar uma máquina (o admin escolhe o dono): nome e id. Vazio para os outros. */
  readonly people: readonly { readonly id: string; readonly name: string }[];
  /** Quem olha só vê as máquinas dele (o locador de fora): a tela se chama "My machines". */
  readonly onlyMine: boolean;
  /** Alguma máquina viva: a tela se atualiza a cada 5 s. */
  readonly active: boolean;
  /** "Cloud now" (marco 11, só o admin): as VMs ligadas, o preço por hora delas e o gasto de hoje. */
  readonly cloud: CloudSummary | null;
}

function gpusLabel(count: number | null, names: readonly string[]): string {
  if (names.length === 0) return count === null || count === 0 ? '—' : `${count} GPU${count === 1 ? '' : 's'}`;
  const distinct = [...new Set(names)];
  return distinct.length === 1 ? `${names.length} × ${distinct[0]}` : names.join(', ');
}

export async function listMachines(ctx: Ctx, timing: AgentTiming = agentTiming()): Promise<MachineList> {
  const viewer = requireUser(ctx);
  const seesAll = can(viewer.role, 'machine:read');
  const canManage = can(viewer.role, 'machine:manage');
  const machines = await ctx.db.machine.findMany({
    // O locador de fora vê só as dele (marco 7).
    where: { removedAt: null, ...(seesAll ? {} : { ownerId: viewer.id }) },
    orderBy: { name: 'asc' },
    include: {
      owner: { select: { id: true, name: true, email: true } },
      cloudVms: { orderBy: { createdAt: 'desc' }, take: 1 },
      tasks: {
        where: { status: 'RUNNING' },
        select: { kind: true, frameStart: true, frameEnd: true, frameStep: true, job: { select: { number: true, ownerId: true, billing: true } } },
      },
    },
  });
  const rows = machines.map((machine): MachineRow => {
    const renders = machine.tasks
      .filter((held) => held.kind === 'RENDER' && held.frameStart !== null && held.frameEnd !== null)
      .sort((a, b) => a.job.number - b.job.number || (a.frameStart ?? 0) - (b.frameStart ?? 0));
    const task = renders[0] ?? machine.tasks[0];
    const beside = machine.tasks.find((held) => held !== task && held.kind === 'PROBE');
    const status = machineStatus(machine, task !== undefined, ctx.now, timing.leaseSeconds);
    // Cada render (as pistas, 0.8.0): os frames, e o número do job quando muda.
    const rendering = renders.map((held, i) => {
      const frames = `frames ${frameRangeLabel(held.frameStart ?? 0, held.frameEnd ?? 0, held.frameStep ?? 1)}`;
      return i === 0 || held.job.number === renders[i - 1]?.job.number ? frames : `#${held.job.number} · ${frames}`;
    });
    const frames = (rendering.length === 0 ? 'reading the scene' : rendering.join(' · ')) + (beside === undefined ? '' : ` · reading #${beside.job.number}`);
    // O job pessoal de outra pessoa (marco 7) não aparece: só que a máquina está ocupada.
    const hidden = task !== undefined && !canSeeJob(viewer, task.job);
    const mine = machine.ownerId === viewer.id;
    const seesRate = canManage || mine;
    // A da nuvem (marco 11): na subida e no desligar, o passo vale mais que o status da máquina.
    const vm = machine.kind === 'CLOUD' && machine.cloudVms[0] !== undefined ? cloudVmView(machine.cloudVms[0], ctx.now) : null;
    const step = vm !== null && vm.statusLabel !== null ? vm : null;
    const doing = task === undefined ? null : hidden ? { jobNumber: null, label: 'Personal job' } : { jobNumber: task.job.number, label: `#${task.job.number} · ${frames}` };
    return {
      id: machine.id,
      name: machine.name,
      kind: vm === null ? KIND_LABEL[machine.kind] : ['Cloud', CLOUD_PROVIDER_LABEL[machine.cloudVms[0]?.provider ?? ''] ?? null, vm.region].filter((part) => part !== null).join(' · '),
      statusLabel: step === null ? MACHINE_STATUS_LABEL[status] : (step.statusLabel ?? ''),
      tone: step === null ? MACHINE_STATUS_TONE[status] : step.status === 'OFF' ? 'neutral' : 'caution',
      doing: step !== null && step.doing !== null && step.status !== 'OFF' ? { jobNumber: null, label: step.doing } : doing,
      // A da nuvem mostra a placa da VM de agora (ou da última): a de antes pode ter sido outra.
      gpus: vm !== null ? vm.label : gpusLabel(machine.gpuCount, machine.gpuNames),
      agentVersion: machine.agentVersion ?? '—',
      // O Redshift junto (13/11/2026): um job nunca mistura duas versões, e a tela mostra a de cada máquina.
      c4dVersion: machine.redshiftVersion === null ? (machine.c4dVersion ?? '—') : `${machine.c4dVersion ?? '—'} · Redshift ${machine.redshiftVersion}`,
      lastSeen: ago(machine.lastSeenAt, ctx.now),
      enabled: machine.enabled,
      owner: machine.owner === null ? null : { id: machine.owner.id, name: machine.owner.name ?? machine.owner.email },
      mine,
      companyAvailable: machine.ownerId === null ? null : machine.companyAvailable,
      canSwitchTakes: canSwitchMachine(viewer, machine, 'takesJobs', !machine.enabled),
      canSwitchCompany: canSwitchMachine(viewer, machine, 'companyAvailable', !machine.companyAvailable),
      canToken: canManage || mine,
      gpuHourRate: seesRate && machine.gpuHourRate !== null ? Number(machine.gpuHourRate) : null,
      update:
        canManage && machine.os !== null && SELF_UPDATING_OS.includes(machine.os)
          ? { pending: machine.updateRequestedAt !== null, available: machine.agentVersion !== APP_VERSION }
          : null,
      cloud: canManage ? vm : null,
      canShutDown: canManage && vm !== null && vm.live && vm.status !== 'STOPPING' && vm.status !== 'DELETING',
      turnOn: canManage && machine.kind === 'CLOUD' && (vm === null || !vm.live) ? { lastProduct: machine.cloudVms[0]?.product ?? null, lastProvider: machine.cloudVms[0]?.provider ?? null, idleShutdown: machine.cloudVms[0]?.idleShutdown ?? true, lastRecipes: machine.cloudVms[0]?.recipes ?? [] } : null,
    };
  });
  const people = canManage
    ? (await ctx.db.user.findMany({ where: { disabledAt: null }, orderBy: [{ name: 'asc' }, { email: 'asc' }], select: { id: true, name: true, email: true } })).map((person) => ({ id: person.id, name: person.name ?? person.email }))
    : [];
  return {
    rows,
    canManage,
    people,
    onlyMine: !seesAll,
    active: rows.some((row) => (row.statusLabel !== MACHINE_STATUS_LABEL.OFFLINE && row.statusLabel !== MACHINE_STATUS_LABEL.DISABLED && row.statusLabel !== 'Off') || row.cloud?.live === true),
    cloud: canManage ? await cloudSummary(ctx) : null,
  };
}
