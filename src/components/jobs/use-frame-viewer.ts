'use client';

/**
 * O estado do visor de frames (0.7.0): qual frame está aberto (pelo NOME — a lista cresce com os
 * frames ao vivo, e o aberto fica onde está), as setas ← e → do teclado enquanto ele está aberto, e os
 * vizinhos carregados antes. As regras moram em `src/lib/jobs/frame-viewer.ts`; aqui só o fio.
 *
 * O `Esc`, o foco preso e a página de trás parada são do modal (o `Modal` do HeroUI, que é o
 * `ModalOverlay` do React Aria — ver `src/components/ui/dialog.tsx`). As setas também não rolam a
 * página: o evento é consumido aqui. E o `Esc` fecha daqui também: se o foco cair para fora do modal
 * (o `body`), o do React Aria não ouve a tecla.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';

import { neighbourUrls, stepFrom, viewerCaption, viewerFrames, type ViewerCaption, type ViewerFrame } from '@/lib/jobs/frame-viewer';
import type { FrameImage } from '@/lib/jobs/read';

export interface FrameViewerState {
  readonly isOpen: boolean;
  /**
   * O frame na tela, com o link da lista de agora. Fechado, continua o último (o modal some com uma
   * animação); se ele sair da faixa com o visor aberto, fica o que estava.
   */
  readonly shown: ViewerFrame | null;
  readonly caption: ViewerCaption | null;
  readonly open: (name: string) => void;
  readonly close: () => void;
  readonly step: (delta: -1 | 1) => void;
}

export function useFrameViewer(images: readonly FrameImage[]): FrameViewerState {
  const frames = useMemo(() => viewerFrames(images), [images]);
  const [state, setState] = useState<{ readonly isOpen: boolean; readonly frame: ViewerFrame } | null>(null);
  const shown = state === null ? null : (frames.find((frame) => frame.name === state.frame.name) ?? state.frame);
  const openName = state?.isOpen === true ? state.frame.name : null;

  const open = useCallback(
    (name: string) => {
      const frame = frames.find((item) => item.name === name);
      if (frame !== undefined) setState({ isOpen: true, frame });
    },
    [frames],
  );
  const close = useCallback(() => setState((now) => (now === null ? null : { ...now, isOpen: false })), []);
  const step = useCallback(
    (delta: -1 | 1) =>
      setState((now) => {
        const next = now?.isOpen === true ? frames.find((frame) => frame.name === stepFrom(frames, now.frame.name, delta)) : undefined;
        return next === undefined ? now : { isOpen: true, frame: next };
      }),
    [frames],
  );

  useEffect(() => {
    if (openName === null) return undefined;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close();
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      step(event.key === 'ArrowLeft' ? -1 : 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openName, step, close]);

  // Os vizinhos já baixados: a seta troca a imagem sem esperar a rede.
  const neighbours = neighbourUrls(frames, openName).join('\n');
  useEffect(() => {
    for (const url of neighbours === '' ? [] : neighbours.split('\n')) new Image().src = url;
  }, [neighbours]);

  return { isOpen: openName !== null, shown, caption: shown === null ? null : viewerCaption(frames, shown), open, close, step };
}
