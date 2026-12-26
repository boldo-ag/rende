/**
 * A BARRA DAS MÁQUINAS (17/10/2026): um bloco por estado, na ordem (Rendering, Idle, Setting up, Offline,
 * Off), o vazio não aparece, e as máquinas em ordem de nome.
 */
import { describe, expect, it } from 'vitest';

import { machineSideKey, machineSidebarGroups } from '@/lib/machines/sidebar-view';

describe('the machines sidebar', () => {
  it('groups by the status of the Machines list, in order, and leaves out the empty ones', () => {
    const groups = machineSidebarGroups([
      { name: 'TOWER-02', kind: 'Tower', statusLabel: 'Idle' },
      { name: 'TOWER-01', kind: 'Tower', statusLabel: 'Rendering' },
      { name: 'CLOUD-01', kind: 'Cloud · Massed', statusLabel: 'Rendering' },
      { name: 'CLOUD-02', kind: 'Cloud · Massed', statusLabel: 'Setting up 2/4' },
      { name: 'CLOUD-03', kind: 'Cloud', statusLabel: 'Off' },
      { name: 'BLUE-MAC', kind: 'Mac', statusLabel: 'Disabled' },
    ]);
    expect(groups.map((group) => [group.label, group.machines.map((machine) => machine.name)])).toEqual([
      ['Rendering', ['CLOUD-01', 'TOWER-01']],
      ['Idle', ['TOWER-02']],
      ['Setting up', ['CLOUD-02']],
      ['Off', ['BLUE-MAC', 'CLOUD-03']],
    ]);
  });

  it('a cloud machine shutting down is still setting up its way out; offline is its own block', () => {
    expect([machineSideKey('Shutting down'), machineSideKey('Offline'), machineSideKey('Disabled')]).toEqual(['setup', 'offline', 'off']);
  });
});
