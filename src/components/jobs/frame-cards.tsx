'use client';

/**
 * OS CARDS DOS FRAMES do job (16/10/2026, a opção D do mockup do time), entre o Drive e as tarefas: os
 * frames que já saíram — os que chegaram por último, na ordem dos frames —, cada um num card com a
 * imagem e o tempo que levou (o mais lento do job em laranja). PNG e JPEG abrem no VISOR
 * (`frame-viewer.tsx`, ← e →, por todas as imagens do job); EXR não tem preview no navegador e aparece
 * pelo nome. No topo, "Download rendered frames" (marco 8). Tudo chega pronto de `getJobDetail`
 * (`frameCards` em `src/lib/jobs/job-board.ts`).
 */

import { Icon } from '@/components/ui';
import { HINT_LOOSE } from '@/components/ui/classes';
import { pill } from '@/components/ui/pill';
import type { FrameCard } from '@/lib/jobs/job-board';
import type { FrameImage } from '@/lib/jobs/read';

import { FrameViewer } from './frame-viewer';
import { SceneThumb } from './scene-thumb';
import { useFrameViewer } from './use-frame-viewer';

export function FrameCards({
  number,
  cards,
  images,
  total,
  download,
  title,
}: {
  readonly number: number;
  readonly cards: readonly FrameCard[];
  /** Todas as imagens do job: o visor anda por elas. */
  readonly images: readonly FrameImage[];
  readonly total: number;
  readonly download: { readonly files: number; readonly size: string } | null;
  readonly title: string;
}) {
  const viewer = useFrameViewer(images);
  return (
    <section className="flex flex-col gap-[14px] rounded-surface bg-card px-[20px] py-[18px]">
      <div className="flex flex-wrap items-center gap-x-[16px] gap-y-[10px]">
        <h2 className={title}>Frames</h2>
        {total === 0 ? null : <span className="fs-11.5 text-fg-tertiary">{total} rendered</span>}
        {download === null ? null : (
          <a className={`${pill('paper')} ml-auto`} download href={`/api/jobs/${number}/frames`}>
            <Icon name="download" size={13} />
            Download rendered frames
            <span className="font-normal text-fg-tertiary">
              {download.files} files · {download.size}
            </span>
          </a>
        )}
      </div>
      {cards.length === 0 ? (
        <p className={`m-0 ${HINT_LOOSE}`}>The frames show up here as they are rendered.</p>
      ) : (
        <>
          <ul className="m-0 flex list-none gap-[10px] overflow-x-auto p-0 pb-[6px]" data-testid="frame-cards">
            {cards.map((card) => (
              <li className="flex w-[164px] shrink-0 flex-col gap-[8px] rounded-r14 bg-sunken p-[8px]" key={card.name}>
                {card.url === null ? (
                  <span className="flex aspect-video w-full items-center justify-center rounded-r8 bg-stage px-[8px] text-center fs-10.5 text-stage-fg-muted">{card.name}</span>
                ) : (
                  <button
                    aria-label={`Open frame ${card.frame}`}
                    className="block w-full cursor-zoom-in rounded-r8 p-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                    onClick={() => viewer.open(card.name)}
                    type="button"
                  >
                    <SceneThumb className="aspect-video w-full rounded-r8" url={card.url} />
                  </button>
                )}
                <span className="flex items-baseline justify-between gap-[6px] px-[2px]">
                  <span className="truncate fs-10.5 font-semibold tabular-nums text-fg">Frame {card.frame}</span>
                  <span className={`flex-none fs-10.5 tabular-nums ${card.slowest ? 'font-semibold text-caution' : 'text-fg-secondary'}`}>{card.time}</span>
                </span>
              </li>
            ))}
          </ul>
          {total > cards.length ? <span className="fs-10.5 text-fg-tertiary">{`Showing the latest ${cards.length} of ${total} frames.`}</span> : null}
        </>
      )}
      <FrameViewer viewer={viewer} />
    </section>
  );
}
