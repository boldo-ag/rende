/**
 * A LISTA DE MÁQUINAS (`/machines`): nome (com o tipo e, desde o marco 7, quem aluga), status, o que
 * está fazendo (o job e os frames; o job pessoal de outra pessoa aparece só como "Personal job"),
 * GPUs, as versões do agente e do C4D e o último sinal. Depois, os dois switches (marco 7): "Takes
 * jobs" e "Acme available" (a máquina da empresa sempre aceita: "Always"). Por fim, as ações: o token
 * novo (o admin, ou o dono) e, para o admin, quem aluga e quanto a empresa paga ("Lessor"). Tudo chega
 * pronto de `src/lib/machines/read.ts`. O nome leva à página da máquina (marco 9).
 *
 * A NUVEM (marco 11): a coluna "Cost" (só o admin, e só se há máquina na nuvem) com o preço por hora e
 * quanto já custou; o status e o "Doing" mostram o passo da subida ou do desligar; "Shut down" devolve a
 * licença e apaga a VM; "Turn on" liga de novo a que está desligada (16/10/2026). O selo do passo reabre a
 * janela do andamento (`CloudStepChip`, 20/11/2026).
 */

import Link from 'next/link';

import { Chip, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, TableScroll } from '@/components/ui';
import { companyLabel, farmOf } from '@/lib/farm';
import type { MachineList } from '@/lib/machines/read';

import { CloudStepChip } from './cloud-step-chip';
import { MachineLessorButton, MachineSwitch, MachineTokenButton } from './machine-actions';
import { MachineDeleteButton } from './machine-delete-button';
import { MachineShutDownButton } from './machine-shutdown-button';
import { MachineTurnOnButton } from './machine-turn-on-button';
import { MachineUpdateButton } from './machine-update-button';

const RATE = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });

export function MachinesTable({ list }: { readonly list: MachineList }) {
  const { rows, canManage, people } = list;
  // A locação (etapa 8a): sem ela, nem a coluna nem o "Lessor".
  const farm = farmOf();
  const actions = canManage || rows.some((row) => row.canToken);
  const cost = rows.some((row) => row.cloud !== null);
  // Uma farm só de Blender não tem a coluna do Cinema 4D (etapa 8c).
  const c4d = rows.some((row) => row.c4dVersion !== '—');
  return (
    <TableScroll card>
      <Table label="Machines">
        <TableHead>
          <TableRow>
            <TableHeaderCell className="w-full">Name</TableHeaderCell>
            <TableHeaderCell>Status</TableHeaderCell>
            <TableHeaderCell>Doing</TableHeaderCell>
            <TableHeaderCell>GPUs</TableHeaderCell>
            {cost ? <TableHeaderCell>Cost</TableHeaderCell> : null}
            <TableHeaderCell>Agent</TableHeaderCell>
            {c4d ? <TableHeaderCell>C4D</TableHeaderCell> : null}
            <TableHeaderCell>Last seen</TableHeaderCell>
            <TableHeaderCell className="whitespace-nowrap">Takes jobs</TableHeaderCell>
            {farm.rentals ? <TableHeaderCell className="whitespace-nowrap">{companyLabel(farm)} available</TableHeaderCell> : null}
            {actions ? <TableHeaderCell align="end">Actions</TableHeaderCell> : null}
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.id}>
              <TableCell>
                <span className="flex min-w-0 flex-col">
                  <Link className="truncate fs-12.5 font-semibold text-fg no-underline hover:underline" href={`/machines/${encodeURIComponent(row.name)}`}>
                    {row.name}
                  </Link>
                  <span className="truncate fs-10.5 text-fg-tertiary">
                    {row.kind}
                    {row.owner === null || !farm.rentals ? '' : ` · rented from ${row.mine ? 'you' : row.owner.name}`}
                    {row.gpuHourRate === null || !farm.rentals ? '' : ` · R$ ${RATE.format(row.gpuHourRate)} per GPU-hour`}
                  </span>
                </span>
              </TableCell>
              <TableCell tight>
                {row.cloud === null ? (
                  <Chip dot tone={row.tone}>
                    {row.statusLabel}
                  </Chip>
                ) : (
                  <CloudStepChip
                    key={row.cloud.vmId}
                    label={row.statusLabel}
                    name={row.name}
                    shuttingDown={row.cloud.status === 'STOPPING' || row.cloud.status === 'DELETING'}
                    step={row.cloud.statusLabel !== null && row.cloud.status !== 'OFF'}
                    tone={row.tone}
                    vmId={row.cloud.vmId}
                  />
                )}
              </TableCell>
              <TableCell className="whitespace-nowrap" muted={row.doing === null || row.doing.jobNumber === null}>
                {row.doing === null ? (
                  '—'
                ) : row.doing.jobNumber === null ? (
                  row.doing.label
                ) : (
                  <Link className="text-fg no-underline hover:underline" href={`/jobs/${row.doing.jobNumber}`}>
                    {row.doing.label}
                  </Link>
                )}
              </TableCell>
              <TableCell className="whitespace-nowrap">{row.gpus}</TableCell>
              {cost ? (
                <TableCell className="whitespace-nowrap" muted={row.cloud === null || !row.cloud.live}>
                  {row.cloud === null ? (
                    '—'
                  ) : (
                    <span className="flex flex-col">
                      <span className="tabular-nums">{row.cloud.live ? row.cloud.rate : 'US$ 0'}</span>
                      <span className="fs-10.5 text-fg-tertiary">{row.cloud.costNote}</span>
                    </span>
                  )}
                </TableCell>
              ) : null}
              <TableCell className="whitespace-nowrap" muted>
                {row.agentVersion}
              </TableCell>
              {c4d ? (
                <TableCell className="whitespace-nowrap" muted>
                  {row.c4dVersion}
                </TableCell>
              ) : null}
              <TableCell className="whitespace-nowrap" muted>
                {row.lastSeen}
              </TableCell>
              <TableCell tight>
                <MachineSwitch allowed={row.canSwitchTakes} id={row.id} name={row.name} on={row.enabled} which="takesJobs" />
              </TableCell>
              {farm.rentals ? <TableCell muted={row.companyAvailable === null} tight>
                {row.companyAvailable === null ? 'Always' : <MachineSwitch allowed={row.canSwitchCompany} id={row.id} name={row.name} on={row.companyAvailable} which="companyAvailable" />}
              </TableCell> : null}
              {actions ? (
                <TableCell align="end" tight>
                  <span className="flex items-center justify-end gap-[6px]">
                    {row.turnOn === null && row.cloud === null ? null : (
                      <MachineTurnOnButton available={row.turnOn !== null} id={row.id} key={`turn-on-${row.id}`} lastIdle={row.turnOn?.idleShutdown ?? true} lastProduct={row.turnOn?.lastProduct ?? null} lastProvider={row.turnOn?.lastProvider ?? null} lastRecipes={row.turnOn?.lastRecipes ?? []} name={row.name} />
                    )}
                    {row.cloud === null ? null : <MachineShutDownButton available={row.canShutDown} costNote={row.cloud.costNote} id={row.id} key={row.cloud.vmId} name={row.name} rate={row.cloud.rate} vmId={row.cloud.vmId} />}
                    {row.update === null ? null : <MachineUpdateButton available={row.update.available} id={row.id} name={row.name} pending={row.update.pending} />}
                    {row.canToken ? <MachineTokenButton id={row.id} name={row.name} /> : null}
                    {canManage && farm.rentals ? <MachineLessorButton id={row.id} name={row.name} ownerId={row.owner?.id ?? null} people={people} rate={row.gpuHourRate} /> : null}
                    {canManage ? <MachineDeleteButton id={row.id} name={row.name} /> : null}
                  </span>
                </TableCell>
              ) : null}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableScroll>
  );
}
