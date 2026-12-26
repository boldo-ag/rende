'use client';

/**
 * As ações de uma linha da lista de jobs (14/10/2026): "Render 331 frames" (o rascunho já analisado,
 * as duas etapas: sai sem abrir o job, e o botão diz quantos frames), "Pause" (o job na fila ou
 * renderizando), "Resume" (o pausado) e "Delete" (o pausado, cancelado ou feito), com borda e cor —
 * renderizar cheio na cor da marca, retomar com borda na cor da marca, pausar em laranja, apagar em
 * cinza (vermelho no hover, desde 21/10/2026). Só para o dono e o admin; quais aparecem vem pronto de `JobRow` (`src/lib/jobs/read.ts`).
 * Só apagar pede confirmação. A cena em "Current Frame" leva o aviso no `title` do botão.
 *
 * "Drive" (21/10/2026, pedido do time): o job já entregue abre a pasta dele no Drive, o mesmo "Open in
 * Drive" da página do job (o "Download do Drive" da farm antiga), com o fundo roxinho, e o "Delete" cinza.
 * Para todo mundo: o Drive decide quem abre.
 */

import { Icon } from '@/components/ui';
import { pill, PillButton } from '@/components/ui/pill';
import type { JobRow } from '@/lib/jobs/read';

import { JobDeleteButton } from './job-delete-button';
import { useJobAction } from './use-job-action';

/** A pasta do job no Drive, numa aba nova. */
export function DriveLink({ number, url, size }: { readonly number: number; readonly url: string; readonly size: 'xs' | 'sm' }) {
  return (
    <a aria-label={`Open job #${number} in Drive`} className={pill('outlineBrand', size)} href={url} rel="noreferrer" target="_blank" title="Open the job folder in Drive">
      <Icon name="external" size={12} />
      Drive
    </a>
  );
}

export function JobRowActions({ row }: { readonly row: JobRow }) {
  const { busy, run } = useJobAction(row.number);
  return (
    <span className="flex items-center justify-end gap-[6px]">
      {row.driveUrl === null ? null : <DriveLink number={row.number} size="xs" url={row.driveUrl} />}
      {row.renderLabel === null ? null : (
        <PillButton aria-label={`${row.renderLabel}, job #${row.number}`} disabled={busy !== null} onClick={() => void run('submit')} size="xs" title={row.renderWarning ?? undefined} tone="filled">
          <Icon name="resume" size={12} />
          {row.renderLabel}
        </PillButton>
      )}
      {row.canPause ? (
        <PillButton aria-label={`Pause job #${row.number}`} disabled={busy !== null} onClick={() => void run('pause')} size="xs" tone="outlineCaution">
          <Icon name="pause" size={12} />
          Pause
        </PillButton>
      ) : null}
      {row.canResume ? (
        <PillButton aria-label={`Resume job #${row.number}`} disabled={busy !== null} onClick={() => void run('resume')} size="xs" tone="outlineBrand">
          <Icon name="resume" size={12} />
          Resume
        </PillButton>
      ) : null}
      {/* Longe dos outros (21/10/2026, o time): apagar não fica colado no "Drive". */}
      {row.canDelete ? (
        <span className="ml-[14px] flex">
          <JobDeleteButton number={row.number} variant="row" />
        </span>
      ) : null}
    </span>
  );
}
