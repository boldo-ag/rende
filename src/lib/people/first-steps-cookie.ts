/** Quem escondeu os primeiros passos: um cookie deste navegador (fora do `first-steps.ts`, que fala com o banco). */
export const FIRST_STEPS_COOKIE = 'rende-first-steps';

export function firstStepsHidden(value: string | undefined): boolean {
  return value === 'hidden';
}
