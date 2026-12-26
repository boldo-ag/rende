'use client';

/**
 * ONDE A CENA CAI — arrastar o `.zip` (o "Save Project with Assets", zipado) ou o `.c4d` solto, ou
 * escolher no seletor. Um arquivo só: o primeiro que vier. A leitura e o upload são de quem chama.
 */

import { useState } from 'react';

import { Icon } from '@/components/ui';
import { HINT_LOOSE } from '@/components/ui/classes';

export interface SceneDropProps {
  readonly onFile: (file: File) => void;
  readonly busy: boolean;
  readonly error: string | null;
  /** O job avulso de upscale (marco 10) troca as frases e o tipo de arquivo. */
  readonly accept?: string;
  readonly title?: string;
  readonly busyTitle?: string;
  readonly hint?: string;
}

export function SceneDrop({ onFile, busy, error, accept = '.zip,.c4d', title = 'Drop the scene here', busyTitle = 'Reading the scene file…', hint }: SceneDropProps) {
  const [over, setOver] = useState(false);
  return (
    <label
      className={`flex min-h-[260px] cursor-pointer flex-col items-center justify-center gap-[10px] rounded-surface border-2 border-dashed px-[24px] py-[32px] text-center transition-colors ${over ? 'border-brand bg-brand-soft' : 'border-edge bg-card hover:bg-raised'}`}
      onDragLeave={() => setOver(false)}
      onDragOver={(event) => {
        event.preventDefault();
        setOver(true);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        const file = event.dataTransfer.files[0];
        if (file !== undefined) onFile(file);
      }}
    >
      <input
        accept={accept}
        className="sr-only"
        data-testid="scene-input"
        disabled={busy}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          if (file !== undefined) onFile(file);
          event.currentTarget.value = '';
        }}
        type="file"
      />
      <span className="flex size-[44px] items-center justify-center rounded-full bg-brand-soft text-brand-text">
        <Icon name="upload" size={20} />
      </span>
      <span className="fs-13 font-semibold text-fg">{busy ? busyTitle : title}</span>
      <span className={`m-0 max-w-[420px] ${HINT_LOOSE}`}>
        {hint ?? 'A .zip of the "Save Project with Assets" folder, or a single .c4d. It goes straight to the farm storage; the preview shows up right away.'}
      </span>
      {error === null ? null : (
        <span className="fs-11.5 text-destructive" role="alert">
          {error}
        </span>
      )}
    </label>
  );
}
