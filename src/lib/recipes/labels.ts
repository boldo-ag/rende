/**
 * AS PALAVRAS DA TELA DE RENDERIZADORES (22/12/2026, etapa 7) — puro: o navegador usa. O nome e a cor de cada
 * acesso e de cada estado do teste, e as frases do "Who can use it": o que muda para quem manda job e para os jobs
 * que já estão na farm, antes de a pessoa confirmar.
 */

import type { RecipeAccess, RecipeTestStatus } from '@/lib/db/types';
import type { Tone } from '@/lib/jobs/labels';

import { DEFAULT_RECIPE } from './ids';

export const ACCESS_LABEL: Readonly<Record<RecipeAccess, string>> = { OFF: 'Off', ADMINS: 'Admins only', EVERYONE: 'Everyone' };
export const ACCESS_TONE: Readonly<Record<RecipeAccess, Tone>> = { OFF: 'neutral', ADMINS: 'caution', EVERYONE: 'positive' };
export const TEST_LABEL: Readonly<Record<RecipeTestStatus, string>> = { QUEUED: 'Waiting', RUNNING: 'Running', PASSED: 'Passed', FAILED: 'Failed', EXPIRED: 'Expired' };
export const TEST_TONE: Readonly<Record<RecipeTestStatus, Tone>> = { QUEUED: 'neutral', RUNNING: 'brand', PASSED: 'positive', FAILED: 'destructive', EXPIRED: 'caution' };

export const ACCESS_OPTIONS = [
  { value: 'OFF', label: 'Off' },
  { value: 'ADMINS', label: 'Admins only' },
  { value: 'EVERYONE', label: 'Everyone' },
] as const;

export interface AccessChange {
  readonly title: string;
  readonly body: string;
  readonly button: string;
  /** Pode parar trabalho de alguém. */
  readonly danger: boolean;
}

export function accessChange({ id, name, jobs, to }: { readonly id: string; readonly name: string; readonly jobs: number; readonly to: 'OFF' | 'ADMINS' | 'EVERYONE' }): AccessChange {
  const farm = id === DEFAULT_RECIPE ? ` ${name} is the renderer of almost every job on this farm.` : '';
  if (to === 'OFF') {
    const waiting = jobs === 0 ? '' : ` ${jobs === 1 ? 'The job' : `The ${jobs} jobs`} already sent will wait until you turn it on again.`;
    return { title: `Turn ${name} off?`, body: `Nobody can send a job with it, and no machine takes its tasks.${waiting}${farm}`, button: 'Turn off', danger: true };
  }
  const runs = 'The machines switched on for it run the commands you see in this page.';
  return to === 'ADMINS'
    ? { title: `${name}: admins only?`, body: `Only admins can send jobs with it. ${runs}${farm}`, button: 'Admins only', danger: farm !== '' }
    : { title: `Let everyone use ${name}?`, body: `Every artist can send jobs with it. ${runs}`, button: 'Everyone', danger: false };
}
