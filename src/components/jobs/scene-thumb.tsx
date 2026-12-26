/**
 * O THUMB DA CENA — o preview que o C4D guarda no `.c4d`, sobre o fundo do PALCO (escuro nos dois
 * temas), inteiro (`contain`). O desenho é o do thumb de outro app nosso (`src/components/thumb.tsx`), sem o
 * scrub. Sem imagem (a cena não tinha preview, ou o job não é de quem olha), um ícone no lugar.
 */

import type { ReactNode } from 'react';

import { Icon } from '@/components/ui';

export interface SceneThumbProps {
  /** Um link do R2 (curto) ou um `blob:` local; `null`: sem preview. */
  readonly url: string | null;
  readonly className?: string;
  /** O ícone pequeno (a lista de jobs). */
  readonly compact?: boolean;
  readonly children?: ReactNode;
}

export function SceneThumb({ url, className = '', compact = false, children }: SceneThumbProps) {
  return (
    <span className={`relative block overflow-hidden bg-stage ${className}`}>
      {url === null ? (
        <span className="absolute inset-0 flex items-center justify-center text-stage-fg-muted">
          <Icon name="image" size={compact ? 12 : 18} />
        </span>
      ) : (
        // eslint-disable-next-line @next/next/no-img-element -- link assinado do R2, que vence; o otimizador do Next guardaria uma cópia vencida.
        <img alt="" className="absolute inset-0 size-full object-contain" draggable={false} loading="lazy" src={url} />
      )}
      {children}
    </span>
  );
}
