'use client';

/**
 * A CAIXA DE MARCAR do redesenho de 10/10/2026 — quadrada, de canto 5 a 7, e não o checkbox
 * redondo do HeroUI. Ela tem três roupas, e todas são do desenho:
 *
 *   `card`     sobre o thumb do vídeo (22px, canto 7): preto translúcido até marcar, roxo marcada;
 *   `row`      numa linha da lista (16px, canto 5): `afundado`, roxo marcada;
 *   `all`      o "marcar todos" (16px, canto 5): `elevado`, roxo com todos marcados.
 *
 * Qualquer uma pode vir TRAVADA (`locked`): azul-cheio, marcada e sem mexer — o que já está no
 * destino do "Add files" (0.23.0). A roupa `publish`, da página de publicar, saiu com ela.
 *
 * Não é um `<input>`: é um botão com `role="checkbox"`, porque mora dentro de cartão clicável e
 * precisa parar o clique (`stopPropagation`) para marcar não abrir o player.
 */

import type { MouseEvent } from 'react';

import { Icon } from './icon';

export type TickBoxLook = 'card' | 'row' | 'all';

export interface TickBoxProps {
  readonly checked: boolean;
  readonly onChange?: (checked: boolean) => void;
  readonly label: string;
  readonly look?: TickBoxLook;
  /** Marcado e travado (azul-cheio): o que já está no destino do "Add files". */
  readonly locked?: boolean;
  /** No cartão: aparece inteira (sem o 45%) — no hover do cartão e no modo de seleção. */
  readonly strong?: boolean;
  readonly className?: string;
}

const SHAPE: Readonly<Record<TickBoxLook, string>> = {
  card: 'size-[22px] rounded-r7',
  row: 'size-[16px] rounded-r5',
  all: 'size-[16px] rounded-r5',
};

const CHECK_PX: Readonly<Record<TickBoxLook, number>> = { card: 18, row: 14, all: 14 };

const EMPTY: Readonly<Record<TickBoxLook, string>> = {
  card: 'bg-scrim-check text-transparent',
  row: 'bg-sunken text-transparent',
  all: 'bg-raised text-transparent',
};

function fill(look: TickBoxLook, checked: boolean, locked: boolean): string {
  if (locked) return 'bg-positive-solid text-on-solid';
  return checked ? 'bg-brand text-on-brand' : EMPTY[look];
}

export function TickBox({ checked, onChange, label, look = 'row', locked = false, strong = false, className = '' }: TickBoxProps) {
  const shown = look !== 'card' || checked || strong ? 'opacity-100' : 'opacity-45 hover:opacity-100';
  return (
    <button
      aria-checked={checked || locked}
      aria-disabled={locked || undefined}
      aria-label={label}
      className={`flex flex-none cursor-pointer items-center justify-center transition-opacity duration-150 ${SHAPE[look]} ${fill(look, checked, locked)} ${shown} ${className}`}
      onClick={(event: MouseEvent) => {
        event.preventDefault();
        event.stopPropagation();
        if (!locked) onChange?.(!checked);
      }}
      role="checkbox"
      type="button"
    >
      <Icon name="done" size={CHECK_PX[look]} />
    </button>
  );
}
