/**
 * A PORTA DA NUVEM (marco 11; a Shadeform em 29/10/2026) — o que o Rende pede a quem aluga as VMs: o
 * estoque, criar, olhar e apagar. Duas implementações: a Massed (`massed.ts`, a primeira) e a Shadeform
 * (`shadeform.ts`, uma API para ~20 nuvens). Desde 30/10/2026 o Rende usa as duas ao mesmo tempo
 * (`env.ts`): o admin escolhe o provedor no "Add machine", e cada VM fica com o dela (`CloudVm.provider`).
 *
 * A regra recebe a porta como argumento; o teste passa uma de mentira (`tests/support/fake-cloud.ts`).
 */

import type { CloudInventory } from './catalog';

export type CloudProviderName = 'massed' | 'shadeform';

/** Na ordem da tela; o primeiro que o servidor tem é o padrão (a Massed tem mais das máquinas grandes dela). */
export const CLOUD_PROVIDERS: readonly CloudProviderName[] = ['massed', 'shadeform'];

export function isCloudProviderName(value: unknown): value is CloudProviderName {
  return typeof value === 'string' && (CLOUD_PROVIDERS as readonly string[]).includes(value);
}

/** O nome na tela (`Cloud · Shadeform · hyperstack montreal-canada-2`). */
export const CLOUD_PROVIDER_LABEL: Readonly<Record<string, string>> = { massed: 'Massed', shadeform: 'Shadeform' };

export interface CloudInstance {
  readonly id: string;
  /** O que o provedor diz (`Running`, `active`…). */
  readonly status: string;
  readonly ip: string | null;
  readonly region: string | null;
}

export interface LaunchInput {
  readonly product: string;
  /** Só letras e números (a Massed recusa o resto). */
  readonly name: string;
  /** O comando que a VM roda ao ligar. */
  readonly command: string;
  /** O preço por hora que o admin viu, em centavos: a Shadeform não cria uma VM mais cara que isso. */
  readonly maxCents: number;
}

export interface CloudProvider {
  readonly name: CloudProviderName;
  inventory(): Promise<CloudInventory>;
  /** Cria a VM e devolve o id dela. */
  launch(input: LaunchInput): Promise<string>;
  /** A VM, ou `null` quando ela não existe mais. */
  instance(id: string): Promise<CloudInstance | null>;
  /** Apaga a VM (de vez: não há pausa). Apagar a que já sumiu dá certo. */
  terminate(id: string): Promise<void>;
  /**
   * O saldo da conta, em centavos de dólar (pode ser negativo). Só quem cobra de um saldo pré-pago tem: a
   * Shadeform apaga as VMs sem aviso quando ele acaba, e a licença da Maxon fica presa nelas (19/11/2026).
   * Abaixo de US$ 5, o worker desliga as VMs dela antes (`cloudTick`).
   */
  balanceCents?(): Promise<number>;
}

/** Os provedores que o servidor tem (com a chave no `.env`), pelo nome. */
export type CloudSet = Readonly<Partial<Record<CloudProviderName, CloudProvider>>>;

/** O provedor pedido, se o servidor tem; senão o padrão (o primeiro de `CLOUD_PROVIDERS` que ele tem). */
export function pickCloud(clouds: CloudSet, wanted?: string | null): CloudProvider | undefined {
  if (isCloudProviderName(wanted) && clouds[wanted] !== undefined) return clouds[wanted];
  for (const name of CLOUD_PROVIDERS) if (clouds[name] !== undefined) return clouds[name];
  return undefined;
}

/** O provedor recusou ou não respondeu. A frase vai para a tela e para o log, nunca com a chave. */
export class CloudProviderError extends Error {
  override readonly name = 'CloudProviderError';
  readonly status: number | null;

  constructor(message: string, status: number | null = null) {
    super(message);
    this.status = status;
  }
}

/** O nome da VM no provedor: `rende` + o nome da máquina, só letras minúsculas e números. */
export function instanceNameFor(machineName: string): string {
  return `rende${machineName.toLowerCase().replace(/[^a-z0-9]/gu, '')}`.slice(0, 40);
}
