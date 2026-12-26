/**
 * A BARRA DE PROGRESSO: um trilho `afundado` em pílula e o preenchimento na cor do estado (roxo
 * andando, verde pronto — o verde escuro da marca, porque o vivo grita numa barra larga —, vermelho falhou, neutro esperando — os papéis do `chip.tsx`).
 *
 * A fração chega pronta (0 a 1) de `src/lib`; a largura é a única coisa calculada aqui, e é
 * geometria, não cor. Sem `'use client'`: a tela de servidor desenha a barra.
 */

export type ProgressTone = 'neutral' | 'brand' | 'positive' | 'caution' | 'destructive';

/** Literais: o Tailwind lê o código-fonte, e uma classe montada em runtime some do CSS. */
const FILL: Readonly<Record<ProgressTone, string>> = {
  neutral: 'bg-fg-muted',
  brand: 'bg-brand',
  positive: 'bg-positive-bar',
  caution: 'bg-caution',
  destructive: 'bg-destructive',
};

export interface ProgressProps {
  /** De 0 a 1. */
  readonly value: number;
  readonly tone?: ProgressTone;
  /** O que o leitor de tela lê (`120 / 241 frames`). */
  readonly label: string;
  readonly className?: string;
}

export function Progress({ value, tone = 'brand', label, className = '' }: ProgressProps) {
  const percent = Math.round(Math.min(1, Math.max(0, value)) * 1000) / 10;
  return (
    <span aria-label={label} aria-valuemax={100} aria-valuemin={0} aria-valuenow={percent} className={`block h-[6px] w-full overflow-hidden rounded-full bg-sunken ${className}`} role="progressbar">
      <span className={`block h-full rounded-full ${FILL[tone]}`} style={{ width: `${percent}%` }} />
    </span>
  );
}
