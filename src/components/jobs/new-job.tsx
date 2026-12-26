'use client';

/**
 * A TELA "NEW JOB" (marco 4): à esquerda, a cena (soltar, o thumb na hora, a barra do upload) e o
 * que o probe leu dela; à direita, o formulário e o "Render". O estado é `use-new-job.ts`.
 */

import type { DraftView } from '@/lib/jobs/draft';
import { extensionsText } from '@/lib/scenes/names';

import { DraftFields } from './draft-fields';
import { SceneDrop } from './scene-drop';
import { ScenePanel } from './scene-panel';
import { SceneReport } from './scene-report';
import { useNewJob } from './use-new-job';

export interface NewJobProps {
  /** O rascunho que já existe (`/jobs/new?draft=12`), ou `null` para começar do zero. */
  readonly draft: DraftView | null;
  readonly priorityCeiling: number;
  /** As cenas que a pessoa pode mandar (`.c4d`, `.blend`), pelas receitas que usa. */
  readonly sceneExtensions: readonly string[];
}

export function NewJob({ draft, priorityCeiling, sceneExtensions }: NewJobProps) {
  const api = useNewJob(draft, priorityCeiling, sceneExtensions);
  const scenes = extensionsText(sceneExtensions);
  const dropping = api.phase === 'empty' || api.phase === 'reading';
  return (
    <div className="grid items-start gap-[20px] lg:grid-cols-[minmax(0,1fr)_360px]">
      <div className="flex min-w-0 flex-col gap-[20px]">
        {dropping ? <SceneDrop
            accept={['.zip', ...sceneExtensions].join(',')}
            busy={api.phase === 'reading'}
            error={api.error}
            hint={`A .zip of the scene folder (with its textures), or a single ${scenes}. It goes straight to the farm storage.`}
            onFile={(file) => void api.pick(file)}
          /> : <ScenePanel api={api} />}
        {dropping ? null : <SceneReport draft={api.draft} />}
      </div>
      <DraftFields api={api} />
    </div>
  );
}
