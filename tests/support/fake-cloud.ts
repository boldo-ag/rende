/**
 * Uma nuvem de mentira, em memória, com a porta `CloudProvider` de `src/lib/cloud/provider.ts`: o estoque
 * que o teste escolhe, as VMs criadas (com o comando de início) e as apagadas.
 */
import type { CloudInventory } from '@/lib/cloud/catalog';
import { CloudProviderError, type CloudInstance, type CloudProvider, type CloudProviderName, type LaunchInput } from '@/lib/cloud/provider';

export interface FakeCloud extends CloudProvider {
  inventoryNow: Record<string, { cents: number; available: number }>;
  readonly launched: Array<LaunchInput & { readonly id: string }>;
  readonly terminated: string[];
  readonly instances: Map<string, CloudInstance>;
  /** A próxima criação falha com esta frase. */
  failNextLaunch: string | null;
}

export function fakeCloud(inventory: CloudInventory = { gpu_4x_6000_ada: { cents: 316, available: 2 }, gpu_1x_6000_ada: { cents: 79, available: 23 } }, name: CloudProviderName = 'massed'): FakeCloud {
  const fake: FakeCloud = {
    name,
    inventoryNow: { ...inventory },
    launched: [],
    terminated: [],
    instances: new Map(),
    failNextLaunch: null,
    async inventory() {
      return { ...fake.inventoryNow };
    },
    async launch(input) {
      if (fake.failNextLaunch !== null) {
        const message = fake.failNextLaunch;
        fake.failNextLaunch = null;
        throw new CloudProviderError(message, 400);
      }
      const id = `vm-${fake.launched.length + 1}`;
      fake.launched.push({ ...input, id });
      fake.instances.set(id, { id, status: 'Running', ip: '10.0.0.1', region: 'Kansas City, MO' });
      return id;
    },
    async instance(id) {
      return fake.instances.get(id) ?? null;
    },
    async terminate(id) {
      fake.terminated.push(id);
      fake.instances.delete(id);
    },
  };
  return fake;
}
