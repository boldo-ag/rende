'use client';

/**
 * O SEGMENTADO do redesenho de 10/10/2026: um trilho em pílula (`afundado` dentro de painel,
 * `papel` sobre a página), 3px de respiro, e o escolhido sobe para `elevado` com `tinta` e peso
 * 600; os outros ficam em `tinta-3`. É o "Who can open it", o "Downloads", as abas Comments/Info
 * do player e a grade/lista dos arquivos.
 *
 * É um grupo de rádio para quem lê a tela (`role="radiogroup"` + `aria-checked`): uma escolha
 * entre poucas, todas à vista. As setas não andam entre eles — Tab passa por cada um, que é o
 * que um grupo de três botões pede.
 */

import type { ReactNode } from 'react';

export interface SegmentedOption<T extends string> {
  readonly value: T;
  readonly label: ReactNode;
  /** O nome para o leitor de tela, quando o rótulo é só um ícone. */
  readonly ariaLabel?: string;
  readonly title?: string;
}

export interface SegmentedProps<T extends string> {
  readonly options: readonly SegmentedOption<T>[];
  readonly value: T;
  readonly onChange: (value: T) => void;
  readonly label: string;
  /** O trilho: `sunken` (afundado, dentro de painel) ou `paper` (papel, sobre a página). */
  readonly track?: 'sunken' | 'paper';
  /** As classes de cada botão (altura, largura, fonte). O padrão é o do "Who can open it". */
  readonly item?: string;
  readonly className?: string;
}

export function Segmented<T extends string>({ options, value, onChange, label, track = 'sunken', item = 'h-[28px] flex-1 fs-11', className = '' }: SegmentedProps<T>) {
  return (
    <div aria-label={label} className={`flex gap-[2px] rounded-full p-[3px] ${track === 'paper' ? 'bg-card' : 'bg-sunken'} ${className}`} role="radiogroup">
      {options.map((option) => (
        <button
          aria-checked={option.value === value}
          aria-label={option.ariaLabel}
          className={`flex cursor-pointer items-center justify-center gap-[7px] whitespace-nowrap rounded-full transition-colors duration-150 ${item} ${option.value === value ? 'bg-raised font-semibold text-fg' : 'text-fg-tertiary hover:text-fg'}`}
          key={option.value}
          onClick={() => onChange(option.value)}
          role="radio"
          title={option.title}
          type="button"
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
