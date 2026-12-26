/**
 * O RELATÓRIO DAS MÁQUINAS (marco 7), as três tabelas de `/reports`:
 *   - Machines: cada máquina no mês (as horas no relógio, as horas de placa da empresa e pessoais, os
 *     frames, os jobs e o que a empresa paga);
 *   - Lessors: o total de cada locador;
 *   - Acme jobs on rented machines: a auditoria — cada job da empresa numa máquina alugada, com o
 *     valor, marcado quando o próprio locador mandou ("Not Acme work" fica na página do job).
 * Os números chegam prontos de `src/lib/reports/machines.ts`.
 */

import Link from 'next/link';

import { Chip, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, TableScroll } from '@/components/ui';
import { SECTION_TITLE } from '@/components/ui/classes';
import { companyLabel, farmOf } from '@/lib/farm';
import type { MachineReport } from '@/lib/reports/machines';

const HOURS = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const MONEY = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function hours(value: number): string {
  if (value === 0) return '—';
  return value < 0.05 ? '< 0.1 h' : `${HOURS.format(value)} h`;
}

function money(value: number): string {
  return value === 0 ? '—' : `R$ ${MONEY.format(value)}`;
}

function Section({ title, note, children }: { readonly title: string; readonly note?: string; readonly children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-[12px]">
      <div className="flex flex-wrap items-baseline justify-between gap-[10px]">
        <h2 className={SECTION_TITLE}>{title}</h2>
        {note === undefined ? null : <span className="fs-11 text-fg-tertiary">{note}</span>}
      </div>
      {children}
    </section>
  );
}

export function MachineReportTables({ report }: { readonly report: MachineReport }) {
  // A locação (etapa 8a): sem ela, só as horas de cada máquina.
  const farm = farmOf();
  const company = companyLabel(farm);
  const rented = !farm.rentals ? [] : report.jobs.filter((row) => row.machine.ownerId !== null && row.job.billing === 'COMPANY');
  return (
    <div className="flex flex-col gap-[28px]">
      <Section note="Render hours: the clock, with the lanes together. GPU hours: each lane times its GPUs." title="Machines">
        <TableScroll card>
          <Table label="Machines this month">
            <TableHead>
              <TableRow>
                <TableHeaderCell className="w-full">Machine</TableHeaderCell>
                <TableHeaderCell align="end" className="whitespace-nowrap">Render hours</TableHeaderCell>
                <TableHeaderCell align="end" className="whitespace-nowrap">GPU hours</TableHeaderCell>
                {farm.rentals ? <TableHeaderCell align="end" className="whitespace-nowrap">{company}</TableHeaderCell> : null}
                {farm.rentals ? <TableHeaderCell align="end" className="whitespace-nowrap">Personal</TableHeaderCell> : null}
                <TableHeaderCell align="end" className="whitespace-nowrap">Frames</TableHeaderCell>
                <TableHeaderCell align="end" className="whitespace-nowrap">Jobs</TableHeaderCell>
                {farm.rentals ? <TableHeaderCell align="end" className="whitespace-nowrap">To pay</TableHeaderCell> : null}
              </TableRow>
            </TableHead>
            <TableBody>
              {report.machines.map((row) => (
                <TableRow key={row.machine.id}>
                  <TableCell>
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate fs-12.5 font-semibold">{row.machine.name}</span>
                      <span className="truncate fs-10.5 text-fg-tertiary">
                        {row.machine.ownerName === null ? (farm.rentals ? company : '') : `Rented from ${row.machine.ownerName}`}
                        {row.machine.removed === true ? ' · removed' : ''}
                      </span>
                    </span>
                  </TableCell>
                  <TableCell align="end" className="whitespace-nowrap">{hours(row.renderHours)}</TableCell>
                  <TableCell align="end" className="whitespace-nowrap">{hours(row.gpuHours)}</TableCell>
                  {farm.rentals ? (
                    <>
                      <TableCell align="end" className="whitespace-nowrap" muted>
                        {hours(row.companyGpuHours)}
                      </TableCell>
                      <TableCell align="end" className="whitespace-nowrap" muted>
                        {hours(row.personalGpuHours)}
                      </TableCell>
                    </>
                  ) : null}
                  <TableCell align="end" className="whitespace-nowrap">{row.frames === 0 ? '—' : row.frames}</TableCell>
                  <TableCell align="end" className="whitespace-nowrap">{row.jobs === 0 ? '—' : row.jobs}</TableCell>
                  {farm.rentals ? <TableCell align="end" className="whitespace-nowrap">{row.machine.ownerId === null ? '' : money(row.amount)}</TableCell> : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableScroll>
      </Section>

      {!farm.rentals || report.lessors.length === 0 ? null : (
        <Section note="Only GPU hours on company jobs that finished, made room or were canceled. Failed tasks and dropped machines do not count." title="Lessors">
          <TableScroll card>
            <Table label="Lessors this month">
              <TableHead>
                <TableRow>
                  <TableHeaderCell className="w-full">Lessor</TableHeaderCell>
                  <TableHeaderCell align="end" className="whitespace-nowrap">Machines</TableHeaderCell>
                  <TableHeaderCell align="end" className="whitespace-nowrap">Paid GPU hours</TableHeaderCell>
                  <TableHeaderCell align="end" className="whitespace-nowrap">To pay</TableHeaderCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {report.lessors.map((row) => (
                  <TableRow key={row.ownerId}>
                    <TableCell className="fs-12.5 font-semibold">{row.ownerName}</TableCell>
                    <TableCell align="end" className="whitespace-nowrap">{row.machines}</TableCell>
                    <TableCell align="end" className="whitespace-nowrap">{hours(row.paidGpuHours)}</TableCell>
                    <TableCell align="end" className="whitespace-nowrap font-semibold">
                      {money(row.amount)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableScroll>
        </Section>
      )}

      {rented.length === 0 ? null : (
        <Section note={`Check the ones the lessor sent: if one was not ${company} work, open it and mark it.`} title={`${company} jobs on rented machines`}>
          <TableScroll card>
            <Table label={`${company} jobs on rented machines`}>
              <TableHead>
                <TableRow>
                  <TableHeaderCell className="w-full">Job</TableHeaderCell>
                  <TableHeaderCell>Machine</TableHeaderCell>
                  <TableHeaderCell align="end" className="whitespace-nowrap">GPU hours</TableHeaderCell>
                  <TableHeaderCell align="end" className="whitespace-nowrap">Frames</TableHeaderCell>
                  <TableHeaderCell align="end" className="whitespace-nowrap">To pay</TableHeaderCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {rented.map((row) => (
                  <TableRow key={`${row.machine.id}-${row.job.id}`}>
                    <TableCell>
                      <span className="flex min-w-0 flex-col">
                        <span className="flex min-w-0 items-center gap-[8px]">
                          {row.job.name === null ? (
                            <span className="truncate fs-12.5 font-semibold">#{row.job.number} · {company} job</span>
                          ) : (
                            <Link className="truncate fs-12.5 font-semibold text-fg no-underline hover:underline" href={`/jobs/${row.job.number}`}>
                              #{row.job.number} · {row.job.name}
                            </Link>
                          )}
                          {row.sentByLessor ? <Chip tone="caution">Sent by the lessor</Chip> : null}
                        </span>
                        <span className="truncate fs-10.5 text-fg-tertiary">{row.job.ownerName}</span>
                      </span>
                    </TableCell>
                    <TableCell className="whitespace-nowrap">{row.machine.name}</TableCell>
                    <TableCell align="end" className="whitespace-nowrap">{hours(row.gpuHours)}</TableCell>
                    <TableCell align="end" className="whitespace-nowrap">{row.frames === 0 ? '—' : row.frames}</TableCell>
                    <TableCell align="end" className="whitespace-nowrap">{money(row.amount)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableScroll>
        </Section>
      )}
    </div>
  );
}
