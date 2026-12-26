'use client';

/**
 * A MOLDURA DA PÁGINA DA MÁQUINA COM A BARRA DAS MÁQUINAS (17/10/2026): as máquinas por estado
 * (`src/lib/machines/sidebar-view.ts`), com "All machines" no fim. O cartão, o fixo na altura da tela e o
 * esconder (o mesmo ⌘\ e o mesmo cookie da página do job) moram em `side-frame.tsx`.
 */

import type { ReactNode } from 'react';

import { SideFrame, type SideDot, type SideGroup } from '@/components/side-frame';
import type { MachineSideGroup, MachineSideKey } from '@/lib/machines/sidebar-view';

export { SidebarOpener } from '@/components/side-frame';

const DOT: Readonly<Record<MachineSideKey, SideDot>> = {
  rendering: 'brand',
  idle: 'positive',
  setup: 'caution',
  offline: 'caution',
  off: 'off',
};

export function MachinesFrame({ groups, current, initialOpen, children }: { readonly groups: readonly MachineSideGroup[]; readonly current: string; readonly initialOpen: boolean; readonly children: ReactNode }) {
  const side: SideGroup[] = groups.map((group, index) => ({
    key: group.key,
    label: group.label,
    count: group.machines.length,
    items: group.machines.map((machine) => ({
      key: machine.name,
      href: `/machines/${encodeURIComponent(machine.name)}`,
      lead: null,
      name: machine.name,
      dot: DOT[group.key],
      current: machine.name === current,
      title: `${machine.name} · ${machine.kind} · ${machine.statusLabel}`,
    })),
    ...(index === groups.length - 1 ? { more: { href: '/machines', label: 'All machines' } } : {}),
  }));
  return (
    <SideFrame emptyLabel="Machines" groups={side} initialOpen={initialOpen} label="Machines">
      {children}
    </SideFrame>
  );
}
