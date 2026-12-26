/**
 * As cores do nível do alerta (marco 12), em classes literais: o Tailwind lê o código-fonte. URGENT vermelho,
 * WARNING amarelo, FARM roxo (era azul até 24/12/2026), INFO cinza.
 */

import type { Tone } from '@/lib/jobs/labels';

export const TONE_DOT: Readonly<Record<Tone, string>> = {
  neutral: 'bg-fg-muted',
  brand: 'bg-brand',
  positive: 'bg-positive',
  caution: 'bg-caution',
  destructive: 'bg-destructive',
};

/** A cor do texto do "Late by 4 h" (ruim), da folga (bom) e do resto. */
export const VERDICT_TEXT: Readonly<Record<'good' | 'bad' | 'neutral', string>> = {
  good: 'text-positive',
  bad: 'text-destructive',
  neutral: 'text-caution',
};
