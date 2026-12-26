/**
 * A BARRA DAS MÁQUINAS (17/10/2026), igual à dos jobs — puro. À
 * esquerda da página de uma máquina, para pular de uma para outra, um bloco por estado (o vazio não aparece):
 *
 *   RENDERING · IDLE · SETTING UP (a nuvem subindo ou desligando) · OFFLINE · OFF (desligada no painel, ou a
 *   nuvem sem VM)
 *
 * e "All machines" no fim. Os estados são os da lista de Machines (`src/lib/machines/read.ts`): quem olha vê as
 * mesmas máquinas lá e aqui (o locador de fora, só as dele).
 */

export type MachineSideKey = 'rendering' | 'idle' | 'setup' | 'offline' | 'off';

export interface MachineSideRow {
  readonly name: string;
  readonly kind: string;
  readonly statusLabel: string;
}

export interface MachineSideGroup {
  readonly key: MachineSideKey;
  readonly label: string;
  readonly machines: readonly MachineSideRow[];
}

const ORDER: ReadonlyArray<{ readonly key: MachineSideKey; readonly label: string }> = [
  { key: 'rendering', label: 'Rendering' },
  { key: 'idle', label: 'Idle' },
  { key: 'setup', label: 'Setting up' },
  { key: 'offline', label: 'Offline' },
  { key: 'off', label: 'Off' },
];

/** O bloco de uma máquina, pelo status que a lista mostra. */
export function machineSideKey(statusLabel: string): MachineSideKey {
  if (statusLabel === 'Rendering') return 'rendering';
  if (statusLabel === 'Idle') return 'idle';
  if (statusLabel.startsWith('Setting up') || statusLabel === 'Shutting down') return 'setup';
  if (statusLabel === 'Offline') return 'offline';
  return 'off';
}

export function machineSidebarGroups(rows: readonly MachineSideRow[]): MachineSideGroup[] {
  return ORDER.map((item) => ({
    key: item.key,
    label: item.label,
    machines: rows.filter((row) => machineSideKey(row.statusLabel) === item.key).sort((a, b) => a.name.localeCompare(b.name)),
  })).filter((group) => group.machines.length > 0);
}
