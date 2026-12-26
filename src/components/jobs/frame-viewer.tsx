'use client';

/**
 * O VISOR DE FRAMES (0.7.0): o frame da faixa abre num modal por cima da página, e não numa aba nova.
 * A imagem inteira, do maior tamanho que cabe, sobre o PALCO (escuro nos dois temas, o fundo do thumb);
 * em cima, o frame, o nome do arquivo, "3 / 12", "Open original" (o arquivo do R2, numa aba) e fechar;
 * dos lados, o anterior e o próximo. ← e → trocam o frame (param nas pontas), `Esc` fecha, e o clique
 * no palco em volta da imagem também. O frame que chega enquanto o visor está aberto (os frames ao
 * vivo) entra na lista sem fechar nem pular.
 *
 * O modal é o `Modal` do HeroUI, o mesmo de `ui/dialog.tsx` (o foco preso e devolvido, o `Esc`, o resto
 * da página inerte e parada), em tela cheia e sem o cartão. O estado e as setas: `use-frame-viewer.ts`.
 */

import { Modal } from '@heroui/react';
import type { MouseEvent } from 'react';

import { Icon } from '@/components/ui';
import { hitsPicture } from '@/lib/jobs/frame-viewer';

import type { FrameViewerState } from './use-frame-viewer';

// Na ponta, a seta fica `aria-disabled` e não `disabled`: o botão desligado com o foco em cima o
// derrubaria para fora do modal (e o `Esc` deixaria de chegar a ele).
const ROUND = 'flex size-[40px] shrink-0 cursor-pointer items-center justify-center rounded-full text-stage-fg transition-colors duration-150 hover:bg-stage-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand aria-disabled:cursor-default aria-disabled:opacity-30 aria-disabled:hover:bg-transparent';

export function FrameViewer({ viewer }: { readonly viewer: FrameViewerState }) {
  const { shown, caption } = viewer;
  // O clique no palco em volta da imagem fecha (o modal ocupa a tela toda: não há "fora" dele). A
  // imagem cresce até caber (`object-contain`): o clique nas faixas vazias da caixa dela também fecha.
  const closeOnStage = (event: MouseEvent<HTMLDivElement>): void => {
    const target = event.target;
    if (target === event.currentTarget) viewer.close();
    if (!(target instanceof HTMLImageElement)) return;
    const box = target.getBoundingClientRect();
    if (!hitsPicture(box, { width: target.naturalWidth, height: target.naturalHeight }, event.clientX - box.left, event.clientY - box.top)) viewer.close();
  };
  return (
    <Modal.Backdrop
      className="bg-stage"
      isOpen={viewer.isOpen}
      onOpenChange={(next) => {
        if (!next) viewer.close();
      }}
    >
      <Modal.Container className="size-full sm:w-full" size="full">
        <Modal.Dialog aria-label={caption === null ? 'Frame' : `${caption.title}, ${caption.position}`} className="h-full max-w-none bg-transparent p-0 text-stage-fg">
          {shown === null || caption === null ? null : (
            <div className="flex h-full min-h-0 flex-col" data-testid="frame-viewer">
              <header className="flex items-center gap-[12px] px-[16px] py-[10px] sm:px-[20px]">
                <span className="flex-none fs-13 font-semibold tabular-nums">{caption.title}</span>
                <span className="min-w-0 truncate fs-11.5 text-stage-fg-muted">{shown.name}</span>
                <span className="flex-none fs-11.5 tabular-nums text-stage-fg-muted">{caption.position}</span>
                <a className="ml-auto hidden flex-none items-center gap-[6px] rounded-full px-[12px] py-[7px] fs-11.5 text-stage-fg no-underline hover:bg-stage-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand sm:flex" href={shown.url} rel="noreferrer" target="_blank">
                  Open original
                  <Icon name="external" size="sm" />
                </a>
                <button aria-label="Close" className={`${ROUND} max-sm:ml-auto`} onClick={viewer.close} type="button">
                  <Icon name="close" size="lg" />
                </button>
              </header>
              <div className="relative flex min-h-0 flex-1 items-center justify-center px-[56px] pb-[20px] sm:px-[72px]" data-testid="frame-stage" onClick={closeOnStage}>
                {/* eslint-disable-next-line @next/next/no-img-element -- link assinado do R2, que vence; o otimizador do Next guardaria uma cópia vencida. */}
                <img alt={caption.title} className="size-full object-contain" draggable={false} src={shown.url} />
                <button aria-label="Previous frame" className={`${ROUND} absolute left-[8px] top-1/2 -translate-y-1/2 sm:left-[16px]`} aria-disabled={!caption.hasPrevious} onClick={() => viewer.step(-1)} type="button">
                  <Icon name="previous" size="lg" />
                </button>
                <button aria-label="Next frame" className={`${ROUND} absolute right-[8px] top-1/2 -translate-y-1/2 sm:right-[16px]`} aria-disabled={!caption.hasNext} onClick={() => viewer.step(1)} type="button">
                  <Icon name="next" size="lg" />
                </button>
              </div>
            </div>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
