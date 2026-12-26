'use client';

/**
 * A MOLDURA DA PÁGINA DO JOB COM A BARRA DOS JOBS (16/10/2026, a opção E do mockup do time): os jobs ativos
 * (RENDERING, QUEUED, PAUSED) e os 10 últimos que terminaram (RECENT), com "All jobs". O cartão, o fixo na
 * altura da tela e o esconder moram em `side-frame.tsx` (a mesma peça da página da máquina, 17/10/2026).
 *
 * Os blocos chegam prontos de `getJobsSidebar` (`src/lib/jobs/read.ts`).
 */

import type { ReactNode } from 'react';

import { SideFrame, type SideDot, type SideGroup } from '@/components/side-frame';
import type { SidebarGroup, SidebarState } from '@/lib/jobs/sidebar-view';

export { SidebarOpener } from '@/components/side-frame';

const DOT: Readonly<Record<SidebarState, SideDot>> = {
  rendering: 'brand',
  queued: 'muted',
  paused: 'caution',
  done: 'positive',
  failed: 'destructive',
  canceled: 'off',
};

export function JobsFrame({ groups, current, initialOpen, children }: { readonly groups: readonly SidebarGroup[]; readonly current: number; readonly initialOpen: boolean; readonly children: ReactNode }) {
  const side: SideGroup[] = groups.map((group) => ({
    key: group.key,
    label: group.label,
    count: group.count,
    items: group.jobs.map((job) => ({ key: String(job.number), href: `/jobs/${job.number}`, lead: `#${job.number}`, name: job.name, dot: DOT[job.state], current: job.number === current, title: `#${job.number} ${job.name}` })),
    ...(group.key === 'recent' ? { more: { href: '/jobs', label: 'All jobs' } } : {}),
  }));
  return (
    <SideFrame emptyLabel="Jobs" groups={side} initialOpen={initialOpen} label="Jobs">
      {children}
    </SideFrame>
  );
}
