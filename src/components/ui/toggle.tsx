'use client';

/**
 * A CHAVE do redesenho de 10/10/2026: 32×18, ligada é `roxo` com a bolinha `sobre-acento`,
 * desligada é `afundado` com a bolinha `tinta-3`. O rótulo vem ao lado, e clicar nele também
 * vira a chave ("They can comment", "Everyone at @exemplo.test", "Link is on").
 *
 * `role="switch"` + `aria-checked`: é o que o leitor de tela anuncia como "ligado/desligado".
 */

import type { ReactNode } from 'react';

export interface ToggleProps {
  readonly on: boolean;
  readonly onChange: (on: boolean) => void;
  /** O rótulo ao lado. Sem ele, `ariaLabel` é obrigatório. */
  readonly children?: ReactNode;
  readonly ariaLabel?: string;
  readonly disabled?: boolean;
  readonly className?: string;
}

/** Só o trilho com a bolinha — para quem já tem o próprio botão em volta (o cartão do link). */
export function ToggleTrack({ on }: { readonly on: boolean }) {
  return (
    <span aria-hidden className={`block h-[18px] w-[32px] flex-none rounded-full p-[2px] transition-colors duration-150 ${on ? 'bg-brand' : 'bg-sunken'}`}>
      <span className={`block size-[14px] rounded-full transition-transform duration-150 ${on ? 'translate-x-[14px] bg-on-brand' : 'translate-x-0 bg-fg-tertiary'}`} />
    </span>
  );
}

export function Toggle({ on, onChange, children, ariaLabel, disabled = false, className = '' }: ToggleProps) {
  return (
    <button
      aria-checked={on}
      aria-label={ariaLabel}
      className={`flex cursor-pointer items-center gap-[10px] text-left disabled:cursor-default disabled:opacity-60 ${className}`}
      disabled={disabled}
      onClick={() => onChange(!on)}
      role="switch"
      type="button"
    >
      <ToggleTrack on={on} />
      {children}
    </button>
  );
}
