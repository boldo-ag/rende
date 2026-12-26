/**
 * OS JOBS EM CARTÕES (`/jobs`, a outra vista da tabela): o cartão de projeto de outro app nosso
 * (`src/app/(app)/projects/project-card.tsx` de lá) com o que um job tem. O thumb da cena em 16:9,
 * com o `#12` e (marco 7) o "Personal" por cima; o nome em Barlow, o dono e o status; a barra de
 * progresso com os frames; e embaixo as máquinas rodando agora, a prioridade e quando foi mandado
 * (com a nuvem de entregue no Drive). O cartão inteiro leva ao job; o "Delete" (job pausado, cancelado
 * ou feito) fica no canto do thumb, fora do link, e o "Drive" do job entregue (21/10/2026) no outro canto.
 *
 * O grid é o de outro app nosso: 280px no mínimo, 14 de vão. Tudo chega pronto de `src/lib/jobs/read.ts`.
 */

import Link from 'next/link';

import { Chip, Icon, Progress } from '@/components/ui';
import { SECTION_TITLE } from '@/components/ui/classes';
import type { JobRow } from '@/lib/jobs/read';

import { JobDeleteButton } from './job-delete-button';
import { DriveLink } from './job-row-actions';
import { SceneThumb } from './scene-thumb';

const ON_THUMB = 'absolute top-[10px] rounded-full px-[9px] py-[3px] fs-10.5 font-semibold';

export function JobsCards({ rows }: { readonly rows: readonly JobRow[] }) {
  return (
    <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,280px),1fr))] items-start gap-[14px] p-0">
      {rows.map((row) => (
        <li className="relative" key={row.number}>
          <JobCard row={row} />
          {/* Fora do link do cartão (botão dentro de link não vale), nos cantos de baixo do thumb. */}
          {row.canDelete || row.driveUrl !== null ? (
            <span className="pointer-events-none absolute inset-x-0 top-0 aspect-video">
              {row.driveUrl === null ? null : (
                <span className="pointer-events-auto absolute bottom-[10px] left-[10px]">
                  <DriveLink number={row.number} size="xs" url={row.driveUrl} />
                </span>
              )}
              {row.canDelete ? (
                <span className="pointer-events-auto absolute bottom-[10px] right-[10px]">
                  <JobDeleteButton number={row.number} variant="card" />
                </span>
              ) : null}
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function JobCard({ row }: { readonly row: JobRow }) {
  return (
    <Link className="flex flex-col overflow-hidden rounded-surface bg-card text-fg no-underline transition-colors duration-150 hover:bg-raised" href={`/jobs/${row.number}`}>
      <SceneThumb className="aspect-video" url={row.thumbUrl}>
        <span className={`${ON_THUMB} left-[10px] bg-scrim-pill text-on-solid tabular-nums`}>#{row.number}</span>
        {row.personal ? <span className={`${ON_THUMB} right-[10px] bg-brand text-on-brand`}>Personal</span> : null}
      </SceneThumb>
      <span className="flex flex-col gap-[11px] px-[16px] pb-[16px] pt-[14px]">
        <span className="flex min-w-0 items-start gap-[10px]">
          <span className="block min-w-0 flex-1">
            <span className={`${SECTION_TITLE} block truncate`}>{row.name}</span>
            <span className="mt-[1px] block truncate fs-11 text-fg-tertiary">{row.owner}</span>
          </span>
          <Chip dot tone={row.tone}>
            {row.statusLabel}
          </Chip>
        </span>
        <span className="flex items-center gap-[10px]">
          <Progress className="min-w-0 flex-1" label={row.progressLabel} tone={row.tone} value={row.progress} />
          <span className="whitespace-nowrap fs-10.5 tabular-nums text-fg-secondary">{row.progressLabel}</span>
        </span>
        <span className="flex flex-wrap items-center gap-x-[12px] gap-y-[4px] fs-10.5 text-fg-tertiary">
          <span className="flex min-w-0 items-center gap-[5px]">
            <Icon name="machines" size={12} />
            <span className="truncate">{row.working === null ? 'No machine now' : row.working.long}</span>
          </span>
          <span className="whitespace-nowrap">Priority {row.priority}</span>
          <span className="ml-auto flex items-center gap-[5px] whitespace-nowrap text-fg-muted">
            {row.delivered ? (
              <span className="flex text-positive" title="Delivered to Drive">
                <Icon label="Delivered to Drive" name="delivered" size={13} />
              </span>
            ) : null}
            {row.submitted === '—' ? 'Not sent yet' : `Sent ${row.submitted}`}
          </span>
        </span>
      </span>
    </Link>
  );
}
