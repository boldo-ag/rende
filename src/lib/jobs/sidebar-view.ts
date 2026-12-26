/**
 * A BARRA DOS JOBS (16/10/2026, a opção E do mockup do time; o desenho é a barra do projeto do
 * outro app nosso) — puro, e o navegador também lê (o cookie). À esquerda da página de um job, para pular de
 * um job para outro:
 *
 *   RENDERING · QUEUED · PAUSED — os jobs ativos, um bloco por estado (o vazio não aparece);
 *   RECENT — os 10 últimos que terminaram (prontos, falhos ou cancelados), e "All jobs" embaixo.
 *
 * Os prontos não entram todos: a barra cresceria todo dia e o scroll não teria
 * fim. Cada linha: a bolinha do estado, o número e o nome numa linha só (o
 * nome em duas linhas fazia viúvas). A leitura do banco é `getJobsSidebar` (`read.ts`).
 */

import type { JobStatus } from '@/lib/db/types';

/** O cookie do aberto/fechado: a página já chega como a pessoa deixou. */
export const SIDEBAR_COOKIE = 'rende_jobs_sidebar';
export const SIDEBAR_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

/** Quantos jobs que terminaram a barra mostra (16/10/2026). */
export const RECENT_JOBS = 10;

/** A cor da bolinha. */
export type SidebarState = 'rendering' | 'queued' | 'paused' | 'done' | 'failed' | 'canceled';

export interface SidebarJob {
  readonly number: number;
  readonly name: string;
  readonly state: SidebarState;
}

export interface SidebarGroup {
  readonly key: 'rendering' | 'queued' | 'paused' | 'recent';
  /** `Rendering`; o caps vem do estilo. */
  readonly label: string;
  /** Quantos (nos ativos); `null` no RECENT, que é sempre um recorte. */
  readonly count: number | null;
  readonly jobs: readonly SidebarJob[];
}

export interface SidebarRow {
  readonly number: number;
  readonly name: string;
  readonly status: JobStatus;
}

/** Os estados ativos, na ordem da barra. */
const ACTIVE: ReadonlyArray<{ readonly status: JobStatus; readonly key: SidebarGroup['key'] & SidebarState; readonly label: string }> = [
  { status: 'RENDERING', key: 'rendering', label: 'Rendering' },
  { status: 'QUEUED', key: 'queued', label: 'Queued' },
  { status: 'PAUSED', key: 'paused', label: 'Paused' },
];

/** Os estados de quem terminou, para o RECENT. */
export const FINISHED_STATUSES: readonly JobStatus[] = ['DONE', 'FAILED', 'CANCELED'];
export const ACTIVE_STATUSES: readonly JobStatus[] = ACTIVE.map((item) => item.status);

const FINISHED_STATE: Partial<Record<JobStatus, SidebarState>> = { DONE: 'done', FAILED: 'failed', CANCELED: 'canceled' };

/** Os blocos da barra: os ativos por estado (o mais novo em cima) e os que terminaram por último. */
export function sidebarGroups(active: readonly SidebarRow[], recent: readonly SidebarRow[]): SidebarGroup[] {
  const groups: SidebarGroup[] = [];
  for (const item of ACTIVE) {
    const jobs = active.filter((row) => row.status === item.status).sort((a, b) => b.number - a.number);
    if (jobs.length > 0) groups.push({ key: item.key, label: item.label, count: jobs.length, jobs: jobs.map((row) => ({ number: row.number, name: row.name, state: item.key })) });
  }
  const finished = recent
    .filter((row) => FINISHED_STATE[row.status] !== undefined)
    .slice(0, RECENT_JOBS)
    .map((row) => ({ number: row.number, name: row.name, state: FINISHED_STATE[row.status] as SidebarState }));
  if (finished.length > 0) groups.push({ key: 'recent', label: 'Recent', count: null, jobs: finished });
  return groups;
}

/** Aberta, a não ser que a pessoa tenha fechado (o cookie). */
export function sidebarOpen(cookie: string | undefined): boolean {
  return cookie !== 'closed';
}
