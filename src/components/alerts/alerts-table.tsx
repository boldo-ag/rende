/**
 * A LISTA DOS ALERTAS (`/alerts`, marco 12): só tabela, no estilo da lista de jobs. Nível, o alerta (o título
 * leva ao alerta aberto; a bolinha roxa é "novo"), o job, o que o Planner diz, a sugestão principal em botão e
 * quando. Embaixo, o rodapé do filtro do Planner: os jobs lentos que NÃO viraram alerta, e por quê. Tudo pronto
 * de `src/lib/alerts/read.ts`.
 */

import type { Route } from 'next';
import Link from 'next/link';

import { Chip, Icon, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, TableScroll } from '@/components/ui';
import type { AlertRow } from '@/lib/alerts/read';
import type { QuietJob } from '@/lib/alerts/rules';

import { DismissIcon, SuggestionButton } from './alert-buttons';
import { VERDICT_TEXT } from './alert-tone';

/** `projects`: os prazos vêm do Planner, ou algum alerta já trouxe um projeto; sem isso, a coluna some (etapa 8a). */
export function AlertsTable({ rows, quiet, plannerOn }: { readonly rows: readonly AlertRow[]; readonly quiet: readonly QuietJob[]; readonly plannerOn: boolean }) {
  const projects = plannerOn || rows.some((row) => row.project !== null);
  return (
    <TableScroll card>
      <Table label="Alerts">
        <TableHead>
          <TableRow>
            <TableHeaderCell className="w-[110px]">Level</TableHeaderCell>
            <TableHeaderCell className="w-full">Alert</TableHeaderCell>
            <TableHeaderCell className="min-w-[200px]">Job</TableHeaderCell>
            {projects ? <TableHeaderCell className="min-w-[220px]">Planner</TableHeaderCell> : null}
            <TableHeaderCell>Suggestion</TableHeaderCell>
            <TableHeaderCell align="end">When</TableHeaderCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map((row) => (
            <TableRow className="relative" key={row.id}>
              <TableCell tight>
                <Chip dot tone={row.tone}>
                  {row.level}
                </Chip>
              </TableCell>
              <TableCell className="w-full max-w-0">
                <Link className="flex min-w-0 flex-col gap-[3px] text-fg no-underline after:absolute after:inset-0" href={`/alerts/${row.id}` as Route} prefetch={false}>
                  <span className={`flex items-center gap-[8px] fs-12.5 ${row.unread ? 'font-bold' : 'font-semibold'}`}>
                    {row.unread ? <span aria-label="New" className="size-[7px] flex-none rounded-full bg-brand" /> : null}
                    <span className="truncate">{row.title}</span>
                  </span>
                  <span className="line-clamp-2 fs-11.5 text-fg-tertiary">{row.detail}</span>
                  {row.snoozed === null && row.status === 'Open' ? null : <span className="fs-10.5 text-fg-muted">{row.snoozed ?? row.status}</span>}
                </Link>
              </TableCell>
              <TableCell>
                {row.job === null ? (
                  <span className="text-fg-muted">—</span>
                ) : (
                  <span className="relative z-10 flex flex-col gap-[2px]">
                    <Link className="whitespace-nowrap fs-12 font-semibold text-fg no-underline hover:underline" href={`/jobs/${row.job.number}` as Route} prefetch={false}>
                      #{row.job.number} {row.job.name}
                    </Link>
                    <span className="fs-10.5 text-fg-tertiary">{row.job.status}</span>
                  </span>
                )}
              </TableCell>
              {!projects ? null : (
              <TableCell>
                {row.project === null ? (
                  <span className="text-fg-muted">—</span>
                ) : (
                  <span className="flex flex-col gap-[2px]">
                    <span className="fs-12 font-semibold">{row.project.name}</span>
                    <span className="fs-11 text-fg-tertiary">{row.project.line}</span>
                    {row.project.verdict === null || row.project.verdictTone === null ? null : <span className={`fs-11 font-semibold ${VERDICT_TEXT[row.project.verdictTone]}`}>{row.project.verdict}</span>}
                  </span>
                )}
              </TableCell>
              )}
              <TableCell>
                {row.suggestion === null ? null : (
                  <span className="relative z-10 flex">
                    <SuggestionButton alertId={row.id} suggestion={row.suggestion} />
                  </span>
                )}
              </TableCell>
              <TableCell align="end">
                <span className="relative z-10 flex items-center justify-end gap-[6px] whitespace-nowrap fs-11.5 text-fg-tertiary">
                  {row.when}
                  {row.status === 'Open' ? <DismissIcon alertId={row.id} /> : null}
                </span>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {quiet.length === 0 ? null : (
        <div className="flex items-start gap-[10px] border-t border-edge px-[20px] py-[14px] fs-11.5 text-fg-tertiary">
          <Icon className="mt-[1px] flex-none" name="info" size={14} />
          <span>
            Filtered by Planner: {quiet.length === 1 ? '1 slow job did' : `${quiet.length} slow jobs did`} not become an alert, because the delivery has time.{' '}
            {quiet.map((job, index) => (
              <span key={`${job.number}-${index}`}>
                {index === 0 ? '' : '; '}
                <Link className="font-semibold text-brand-text no-underline hover:underline" href={`/jobs/${job.number}` as Route} prefetch={false}>
                  #{job.number} {job.name}
                </Link>{' '}
                ({job.reason})
              </span>
            ))}
            .
          </span>
        </div>
      )}
    </TableScroll>
  );
}
