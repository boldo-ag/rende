/**
 * A LISTA DE JOBS (`/jobs`): `#`, o thumb da cena, nome e dono, status (com a marca de entregue no
 * Drive, 0.9.0), progresso (a barra e "120 / 241 frames"), prioridade, as máquinas rodando agora e
 * quando foi mandado. A tabela do Planner, dentro do cartão, com o respiro de toda tabela do Rende
 * (`.ui-table` no `globals.css`). É a vista padrão; a outra são os cartões (`jobs-cards.tsx`). Tudo chega pronto de `src/lib/jobs/read.ts`: aqui é só desenho.
 *
 * Sem `'use client'`: a tela é de servidor, e a linha leva ao job por um `Link` no nome que cobre a
 * linha inteira (14/10/2026: antes só o nome e o thumb abriam o job, e o clique no resto da linha
 * não fazia nada). As ações ficam por cima dele: "Render 331 frames" no rascunho já analisado (as
 * duas etapas), "Pause", "Resume" e "Delete", e "Drive" no job entregue (21/10/2026).
 */

import Link from 'next/link';

import { Chip, Icon, Progress, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, TableScroll } from '@/components/ui';
import type { JobRow } from '@/lib/jobs/read';

import { JobRowActions } from './job-row-actions';
import { SceneThumb } from './scene-thumb';

export function JobsTable({ rows }: { readonly rows: readonly JobRow[] }) {
  // A coluna das ações só aparece se alguma linha tem ação para quem olha.
  const actions = rows.some((row) => row.driveUrl !== null || row.canPause || row.canResume || row.canDelete || row.renderLabel !== null);
  return (
    <TableScroll card>
      <Table label="Jobs">
        <TableHead>
          <TableRow>
            <TableHeaderCell align="end" className="w-[56px]">#</TableHeaderCell>
            <TableHeaderCell className="w-full min-w-[220px]">Name</TableHeaderCell>
            <TableHeaderCell>Status</TableHeaderCell>
            <TableHeaderCell className="min-w-[200px]">Progress</TableHeaderCell>
            <TableHeaderCell align="end">Priority</TableHeaderCell>
            <TableHeaderCell>Machines</TableHeaderCell>
            <TableHeaderCell>Submitted</TableHeaderCell>
            {actions ? <TableHeaderCell align="end">Actions</TableHeaderCell> : null}
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map((row) => (
            <TableRow className="relative" key={row.number}>
              <TableCell align="end" muted>
                {row.number}
              </TableCell>
              {/* O nome fica com o que sobra e corta com "…" (`max-w-0`): a tabela cabe na largura dela (16/10/2026). */}
              <TableCell className="w-full max-w-0">
                <Link className="flex min-w-0 items-center gap-[10px] no-underline after:absolute after:inset-0" href={`/jobs/${row.number}`}>
                  <SceneThumb className="h-[34px] w-[60px] shrink-0 rounded-r6" compact url={row.thumbUrl} />
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate fs-12.5 font-semibold text-fg">{row.name}</span>
                    <span className="truncate fs-10.5 text-fg-tertiary">
                      {row.owner}
                      {row.personal ? ' · personal' : ''}
                    </span>
                  </span>
                </Link>
              </TableCell>
              <TableCell tight>
                <span className="flex items-center gap-[6px]">
                  <Chip dot tone={row.tone}>
                    {row.statusLabel}
                  </Chip>
                  {row.delivered ? (
                    <span className="flex text-positive" title="Delivered to Drive">
                      <Icon label="Delivered to Drive" name="delivered" size={14} />
                    </span>
                  ) : null}
                </span>
              </TableCell>
              <TableCell>
                <span className="flex items-center gap-[10px]">
                  <Progress className="min-w-[80px] flex-1" label={row.progressLabel} tone={row.tone} value={row.progress} />
                  <span className="whitespace-nowrap fs-11 tabular-nums text-fg-secondary">{row.progressLabel}</span>
                </span>
              </TableCell>
              <TableCell align="end">{row.priority}</TableCell>
              {/* Só a conta (16/10/2026): quais máquinas, a página do job diz. */}
              <TableCell className="whitespace-nowrap tabular-nums" muted={row.working === null}>
                {row.working === null ? '—' : <span title={row.working.long}>{row.working.short}</span>}
              </TableCell>
              <TableCell className="whitespace-nowrap" muted>
                {row.submitted}
              </TableCell>
              {actions ? (
                <TableCell align="end">
                  <span className="relative z-10">
                    <JobRowActions row={row} />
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
