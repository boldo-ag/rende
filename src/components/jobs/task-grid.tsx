/**
 * A GRADE DE TAREFAS do job (`/jobs/[number]`; o desenho da 0.12.1, de volta em 16/10/2026 — a opção D
 * do mockup do time): uma peça por tarefa — com 1 frame por tarefa, uma por frame. A cor é a do estado
 * (`taskTone` em `src/lib/jobs/labels.ts`): roxo rodando, verde feita, vermelho falhou, laranja voltou
 * depois de falhar ou está cedendo a máquina, neutro esperando. No canto, o percentual do frame que roda
 * (ou o status); embaixo, a máquina com a placa e, numa 2ª linha, o tempo (`01h 17min 45s`), e a barra.
 * A falha aparece ao parar o mouse na peça. A grade mora numa caixa de no máximo 800 px de altura e rola
 * por dentro: a página não cresce com o job.
 * Tudo chega pronto de `taskTiles` (`src/lib/jobs/job-board.ts`).
 */

import type { ReactNode } from 'react';

import { Progress } from '@/components/ui';
import { HINT_LOOSE } from '@/components/ui/classes';
import type { TaskTile } from '@/lib/jobs/job-board';
import type { Tone } from '@/lib/jobs/labels';

/** O fundo da peça por tom. Literais: o Tailwind lê o código-fonte. */
const TILE: Readonly<Record<Tone, string>> = {
  neutral: 'bg-sunken',
  brand: 'bg-brand-soft',
  positive: 'bg-positive-tile',
  caution: 'bg-caution-soft',
  destructive: 'bg-destructive-soft',
};

const INK: Readonly<Record<Tone, string>> = {
  neutral: 'text-fg-tertiary',
  brand: 'text-brand-text',
  positive: 'text-positive',
  caution: 'text-caution',
  destructive: 'text-destructive',
};

function Tile({ tile }: { readonly tile: TaskTile }) {
  return (
    <li className={`flex min-w-0 flex-col gap-[5px] rounded-r10 px-[10px] py-[8px] ${TILE[tile.tone]}`} title={tile.tip ?? undefined}>
      <span className="flex items-baseline justify-between gap-[6px]">
        <span className={`truncate fs-12 font-semibold tabular-nums ${tile.muted ? 'text-fg-tertiary' : 'text-fg'}`}>{tile.label}</span>
        <span className={`flex-none fs-10 font-semibold tabular-nums ${INK[tile.tone]}`}>{tile.corner}</span>
      </span>
      <span className="truncate fs-10.5 tabular-nums text-fg-tertiary">{tile.detail}</span>
      {/* A 2ª linha sempre existe (vazia na espera): as barras ficam na mesma altura em toda a grade. */}
      <span className="truncate fs-10.5 tabular-nums text-fg-secondary">{tile.time ?? '\u00a0'}</span>
      <Progress label={`${tile.label}: ${tile.corner}`} tone={tile.tone} value={tile.progress} />
    </li>
  );
}

export function TaskGrid({ tiles, summary, title }: { readonly tiles: readonly TaskTile[]; readonly summary: string; readonly title: string }): ReactNode {
  return (
    <section className="flex max-h-[800px] min-h-0 flex-col gap-[14px] rounded-surface bg-card px-[20px] py-[18px]">
      <div className="flex flex-wrap items-baseline justify-between gap-[10px]">
        <h2 className={title}>Tasks</h2>
        {tiles.length === 0 ? null : <span className="fs-11.5 text-fg-tertiary">{summary}</span>}
      </div>
      {tiles.length === 0 ? (
        <p className={`m-0 ${HINT_LOOSE}`}>The tasks show up here once the scene is analyzed and the job is sent.</p>
      ) : (
        <ul aria-label="Tasks" className="m-0 grid min-h-0 flex-1 list-none auto-rows-min grid-cols-[repeat(auto-fill,minmax(172px,1fr))] content-start gap-[6px] overflow-y-auto p-0 pr-[4px]">
          {tiles.map((tile) => (
            <Tile key={tile.id} tile={tile} />
          ))}
        </ul>
      )}
    </section>
  );
}
