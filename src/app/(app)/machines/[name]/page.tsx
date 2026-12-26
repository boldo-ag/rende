/**
 * `/machines/[name]` — uma máquina (marco 9): o cabeçalho (status, o que ela é) com a manutenção do admin
 * ("Update agent", "Restart machine", "Clean cache"), os fatos (placas, versões, último sinal, há quanto
 * tempo está ligada, as horas do mês), o que ela faz agora, o estado das placas, da CPU, da memória e do
 * disco (o agente manda a cada 30 s), as últimas tentativas com o erro e, para o admin, o log do agente.
 * Atualiza sozinha a cada 5 s enquanto a máquina está viva ou um pedido espera. Tudo vem pronto de
 * `getMachineDetail` (`src/lib/machines/detail.ts`).
 *
 * À esquerda, a barra das máquinas (17/10/2026, `machines-frame.tsx`), para pular de uma para outra.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';

import { AgentLog, MachineCleanButton, MachineRestartButton } from '@/components/machines/machine-maintenance';
import { MachineRecipeToggle } from '@/components/machines/machine-recipe-toggle';
import { MachinesFrame, SidebarOpener } from '@/components/machines/machines-frame';
import { MachineUpdateButton } from '@/components/machines/machine-update-button';
import { RefreshWhile } from '@/components/refresh-while';
import { Chip, Icon, Progress } from '@/components/ui';
import { HINT_LOOSE, OVERLINE, PAGE_TITLE, SECTION_TITLE_LG } from '@/components/ui/classes';
import type { Tone } from '@/lib/jobs/labels';
import { SIDEBAR_COOKIE, sidebarOpen } from '@/lib/jobs/sidebar-view';
import { framesLabel, getMachineDetail, type Meter } from '@/lib/machines/detail';
import { listMachines } from '@/lib/machines/read';
import { machineSidebarGroups } from '@/lib/machines/sidebar-view';
import { requestCtx } from '@/lib/server/api';

type Props = { readonly params: Promise<{ name: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: decodeURIComponent((await params).name) };
}

/** A cor da temperatura. Literais: o Tailwind lê o código-fonte. */
const TEMP_TEXT: Readonly<Record<Tone, string>> = {
  neutral: 'text-fg',
  brand: 'text-brand-text',
  positive: 'text-positive',
  caution: 'text-caution',
  destructive: 'text-destructive',
};

function Fact({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-[3px]">
      <dt className={OVERLINE}>{label}</dt>
      <dd className="m-0 truncate fs-12.5 tabular-nums text-fg">{children}</dd>
    </div>
  );
}

function MeterLine({ label, meter }: { readonly label: string; readonly meter: Meter | null }) {
  return (
    <div className="flex min-w-0 flex-col gap-[6px]">
      <span className="flex items-baseline justify-between gap-[10px]">
        <span className="whitespace-nowrap fs-11.5 text-fg-secondary">{label}</span>
        <span className={`truncate fs-11.5 tabular-nums ${meter === null ? 'text-fg-muted' : 'text-fg'}`}>{meter?.label ?? '—'}</span>
      </span>
      <Progress label={`${label}: ${meter?.label ?? 'unknown'}`} tone={meter?.tone ?? 'neutral'} value={meter?.value ?? 0} />
    </div>
  );
}

/** O card de uma peça (a placa, a CPU, a memória, o disco): o nome, o número grande e os medidores. */
function HardwareCard({
  overline,
  name,
  big,
  bigTone,
  footer,
  children,
}: {
  readonly overline: string;
  readonly name: string;
  readonly big: string;
  readonly bigTone: Tone;
  readonly footer?: string | null;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-[12px] rounded-r12 bg-raised px-[16px] py-[14px]">
      <span className="flex items-start justify-between gap-[10px]">
        <span className="flex min-w-0 flex-col gap-[2px]">
          <span className={OVERLINE}>{overline}</span>
          <span className="truncate fs-12.5 font-semibold text-fg">{name}</span>
        </span>
        <span className={`whitespace-nowrap font-display fs-25.5 font-semibold leading-none tabular-nums ${TEMP_TEXT[bigTone]}`}>{big}</span>
      </span>
      {children}
      {footer === undefined || footer === null ? null : <span className="mt-auto truncate fs-11.5 tabular-nums text-fg-tertiary">{footer}</span>}
    </div>
  );
}

export default async function MachinePage({ params }: Props) {
  const ctx = await requestCtx();
  const [machine, list] = await Promise.all([getMachineDetail(ctx, { name: decodeURIComponent((await params).name) }), listMachines(ctx)]);
  if (machine === null) notFound();
  const { health, maintenance } = machine;
  return (
    // A barra das máquinas (17/10/2026): a mesma peça da página do job, fixa na altura da tela.
    <MachinesFrame current={machine.name} groups={machineSidebarGroups(list.rows)} initialOpen={sidebarOpen((await cookies()).get(SIDEBAR_COOKIE)?.value)}>
      <div className="mx-auto flex w-full max-w-[1400px] flex-col gap-[20px] px-[4px] pt-[16px] md:px-[16px]">
        <RefreshWhile active={machine.active} />
        <div className="flex items-center gap-[12px]">
          <SidebarOpener />
          <Link className="flex w-fit items-center gap-[6px] fs-11.5 text-fg-tertiary no-underline hover:text-fg" href="/machines">
            <Icon name="back" size={13} />
            Machines
          </Link>
        </div>
        <header className="flex flex-wrap items-start gap-x-[20px] gap-y-[14px]">
          <div className="flex min-w-0 flex-col gap-[8px]">
            <span className={OVERLINE}>{machine.subtitle}</span>
            <span className="flex flex-wrap items-center gap-[12px]">
              <h1 className={PAGE_TITLE}>{machine.name}</h1>
              <Chip dot size="md" tone={machine.tone}>
                {machine.statusLabel}
              </Chip>
            </span>
          </div>
          {maintenance === null ? null : (
            <div className="ml-auto flex flex-wrap items-center gap-[10px]">
              {maintenance.update === null ? null : <MachineUpdateButton available={maintenance.update.available} id={machine.id} name={machine.name} pending={maintenance.update.pending} size="md" />}
              {maintenance.needsUpdate ? null : <MachineCleanButton id={machine.id} pending={maintenance.clean.pending} />}
              {maintenance.restart === null || maintenance.needsUpdate ? null : <MachineRestartButton id={machine.id} name={machine.name} pending={maintenance.restart.pending} />}
            </div>
          )}
        </header>
        {maintenance?.needsUpdate === true ? (
          <p className="m-0 flex items-center gap-[8px] rounded-r12 bg-caution-soft px-[14px] py-[10px] fs-12 text-caution">
            <Icon name="warning" size={13} />
            This agent ({machine.agentVersion}) does not send the machine status yet. Use “Update agent” to get the GPU temperatures, the disk, the restart and the log.
          </p>
        ) : null}
        <section className="flex flex-col gap-[16px] rounded-surface bg-card px-[20px] py-[18px]">
          <dl className="m-0 grid grid-cols-2 gap-x-[24px] gap-y-[14px] sm:grid-cols-4">
            <Fact label="GPUs">{machine.gpus}</Fact>
            <Fact label="Render lanes">{machine.lanes}</Fact>
            <Fact label="Agent">{machine.agentVersion}</Fact>
            {machine.c4dVersion === '—' ? null : <Fact label="Cinema 4D">{machine.c4dVersion}</Fact>}
            {/* Os renderizadores (21/12/2026): só o admin vê e liga. */}
            {(machine.renderers ?? []).map((renderer) => (
              <Fact key={renderer.id} label={renderer.name}>
                <MachineRecipeToggle enabled={renderer.enabled} id={machine.id} name={renderer.name} recipeId={renderer.id} seen={renderer.seen} version={renderer.version} />
              </Fact>
            ))}
            <Fact label="Last seen">{machine.lastSeen}</Fact>
            <Fact label="Up for">{health?.uptime ?? '—'}</Fact>
            <Fact label={`Rendered in ${machine.month.label}`}>
              {machine.month.hours}
              {machine.month.frames === 0 ? '' : ` · ${framesLabel(machine.month.frames)}`}
            </Fact>
            <Fact label="Takes jobs">{machine.enabled ? 'Yes' : 'No (switched off in Machines)'}</Fact>
          </dl>
          {machine.doing.length === 0 ? null : (
            <div className="flex flex-col gap-[8px] border-t border-edge pt-[14px]">
              <span className={OVERLINE}>Doing now</span>
              {machine.doing.map((row) => (
                <span className="flex flex-wrap items-center gap-x-[12px] gap-y-[2px] fs-12.5" key={row.key}>
                  {row.jobNumber === null ? (
                    <span className="text-fg-secondary">{row.label}</span>
                  ) : (
                    <Link className="font-semibold text-fg no-underline hover:underline" href={`/jobs/${row.jobNumber}`}>
                      {row.label}
                    </Link>
                  )}
                  {row.lane === null ? null : <span className="fs-11.5 text-fg-secondary">{row.lane}</span>}
                  <span className="fs-11.5 tabular-nums text-fg-tertiary">{row.since}</span>
                </span>
              ))}
            </div>
          )}
        </section>
        <section className="flex flex-col gap-[16px] rounded-surface bg-card px-[20px] py-[18px]">
          <div className="flex flex-wrap items-baseline gap-x-[14px] gap-y-[4px]">
            <h2 className={SECTION_TITLE_LG}>Hardware</h2>
            {health === null ? null : (
              <span className={`fs-11.5 ${health.stale ? 'text-caution' : 'text-fg-tertiary'}`}>
                {health.stale ? `The agent stopped sending: these numbers are from ${health.at}` : `Updated ${health.at}`}
                {health.driver === null ? '' : ` · NVIDIA driver ${health.driver}`}
              </span>
            )}
          </div>
          {health === null ? (
            <p className={`m-0 ${HINT_LOOSE}`}>The GPU temperatures, the memory and the disk show up here once the agent (0.14.0 or newer) sends its status, every 30 seconds.</p>
          ) : (
            <>
              {/* As placas e, ao lado, um card só com a CPU, a memória e o disco (20/11/2026), no mesmo desenho. */}
              <div className="grid gap-[12px] sm:grid-cols-2 xl:grid-cols-4">
                {health.gpus.map((gpu) => (
                  <HardwareCard big={gpu.temp} bigTone={gpu.tempTone} footer={gpu.power === null ? 'Power —' : `Power ${gpu.power}`} key={gpu.index} name={gpu.name} overline={`GPU ${gpu.index}`}>
                    <MeterLine label="Usage" meter={gpu.usage} />
                    <MeterLine label="VRAM" meter={gpu.vram} />
                  </HardwareCard>
                ))}
                <HardwareCard
                  big={health.cpu.temp ?? '—'}
                  bigTone={health.cpu.temp === null ? 'neutral' : health.cpu.tempTone}
                  footer={`${health.cpu.power === null ? 'Power —' : `Power ${health.cpu.power}`} · ${health.cpu.cores} threads`}
                  name={health.cpu.model ?? 'CPU'}
                  overline="System"
                >
                  <MeterLine label="CPU" meter={health.cpu.usage} />
                  <MeterLine label="Memory" meter={health.memory} />
                  <MeterLine label="Disk" meter={health.disk.meter} />
                </HardwareCard>
              </div>
              {health.disk.low ? (
                <p className="m-0 flex items-center gap-[8px] fs-12 text-destructive">
                  <Icon name="warning" size={13} />
                  Less than 30 GB free. A scene that does not fit goes to another machine. {maintenance === null ? '' : 'Try “Clean cache”.'}
                </p>
              ) : null}
            </>
          )}
        </section>
        <section className="flex flex-col gap-[12px] rounded-surface bg-card px-[20px] py-[18px]">
          <h2 className={SECTION_TITLE_LG}>Recent work</h2>
          {machine.recent.length === 0 ? (
            <p className={`m-0 ${HINT_LOOSE}`}>Nothing yet. The last 20 tasks this machine picked up show up here.</p>
          ) : (
            <ol aria-label="Recent work" className="m-0 flex list-none flex-col p-0">
              {machine.recent.map((row) => (
                <li className="flex flex-col gap-[4px] border-b border-edge py-[10px] last:border-b-0" key={row.id}>
                  <span className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-[14px] gap-y-[4px] md:grid-cols-[minmax(0,1fr)_170px_110px_120px_130px]">
                    <span className="min-w-0 truncate fs-12.5">
                      {row.jobNumber === null ? (
                        <span className="text-fg-secondary">{row.job}</span>
                      ) : (
                        <Link className="font-semibold text-fg no-underline hover:underline" href={`/jobs/${row.jobNumber}`}>
                          {row.job}
                        </Link>
                      )}
                    </span>
                    <span className="truncate fs-12 text-fg-secondary">{row.what}</span>
                    <span className="justify-self-start">
                      <Chip dot tone={row.tone}>
                        {row.outcome}
                      </Chip>
                    </span>
                    <span className="whitespace-nowrap fs-12 tabular-nums text-fg-secondary">
                      {row.duration}
                      {row.frames === 0 ? '' : ` · ${framesLabel(row.frames)}`}
                    </span>
                    <span className="whitespace-nowrap text-right fs-11.5 tabular-nums text-fg-tertiary">{row.when}</span>
                  </span>
                  {row.error === null ? null : <span className="fs-11.5 leading-[1.45] text-destructive">{row.error}</span>}
                </li>
              ))}
            </ol>
          )}
        </section>
        {maintenance === null ? null : (
          <section className="flex flex-col gap-[14px] rounded-surface bg-card px-[20px] py-[18px]">
            <div className="flex flex-wrap items-baseline gap-x-[14px] gap-y-[4px]">
              <h2 className={SECTION_TITLE_LG}>Agent log</h2>
              {maintenance.clean.last === null ? null : <span className="fs-11.5 text-fg-tertiary">Last cache clean: {maintenance.clean.last}</span>}
            </div>
            <AgentLog disabled={maintenance.needsUpdate} id={machine.id} log={maintenance.log} />
          </section>
        )}
      </div>
    </MachinesFrame>
  );
}
