'use client';

/**
 * A CENA QUE ESTÁ SUBINDO (ou subiu): o thumb na hora, o arquivo, o `.c4d` escolhido (num zip com
 * mais de um, dá para trocar enquanto sobe) e a barra do upload, com o "Cancel upload" (21/10/2026; no
 * upload falho, "Choose another file").
 */

import { Icon, Progress } from '@/components/ui';
import { FIELD, FIELD_LABEL, HINT } from '@/components/ui/classes';
import { pill } from '@/components/ui/pill';
import { uploadFraction, uploadProgressLabel } from '@/lib/uploads/progress';

import { SceneThumb } from './scene-thumb';
import type { NewJobApi } from './use-new-job';

export function ScenePanel({ api }: { readonly api: NewJobApi }) {
  const { phase, progress } = api;
  const finishing = progress.total > 0 && progress.loaded >= progress.total;
  const status = phase === 'uploaded' ? (api.number === null ? 'Uploaded' : `Uploaded · job #${api.number}`) : phase === 'failed' ? 'The upload failed' : finishing ? 'Finishing the upload…' : uploadProgressLabel(progress.loaded, progress.total);
  return (
    <section className="flex flex-col gap-[14px] rounded-surface bg-card px-[20px] py-[18px]" data-testid="scene-panel">
      <SceneThumb className="aspect-video w-full rounded-r14" url={api.thumbUrl} />
      <div className="flex min-w-0 items-center gap-[8px]">
        <Icon className="text-fg-tertiary" name="document" size="sm" />
        <span className="truncate fs-12.5 font-semibold text-fg">{api.fileName}</span>
      </div>
      {api.scenes.length > 1 ? (
        <label className="flex flex-col gap-[6px]">
          <span className={FIELD_LABEL}>Scene file</span>
          <select className={`${FIELD} h-[36px] fs-12`} disabled={phase !== 'uploading'} onChange={(event) => void api.chooseScene(event.currentTarget.value)} value={api.scene ?? ''}>
            {api.scenes.map((path) => (
              <option key={path} value={path}>
                {path}
              </option>
            ))}
          </select>
          <span className={HINT}>{phase === 'uploading' ? 'This zip has more than one .c4d. Pick the one to render.' : 'The scene file is fixed once the upload ends.'}</span>
        </label>
      ) : null}
      <span className="flex items-center gap-[12px]">
        <Progress className="flex-1" label={status} tone={phase === 'failed' ? 'destructive' : phase === 'uploaded' ? 'positive' : 'brand'} value={phase === 'uploaded' ? 1 : uploadFraction(progress.loaded, progress.total)} />
        <span className="whitespace-nowrap fs-11.5 tabular-nums text-fg-secondary" data-testid="upload-status">
          {status}
        </span>
        {phase === 'uploading' && !finishing ? (
          <button className={pill('paperDanger', 'xs')} onClick={api.cancel} type="button">
            Cancel upload
          </button>
        ) : phase === 'failed' ? (
          <button className={pill('paper', 'xs')} onClick={api.cancel} type="button">
            Choose another file
          </button>
        ) : null}
      </span>
    </section>
  );
}
