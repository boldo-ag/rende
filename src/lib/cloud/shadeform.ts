/**
 * A SHADEFORM PELA API REST (29/10/2026) — a porta da nuvem (`provider.ts`) por cima de ~20 nuvens
 * (Hyperstack, Verda, Crusoe, a própria Massed…), com uma conta só. A Massed ficou sem máquinas em
 * 29/10/2026; daqui o Rende pega a mais barata que tem a placa agora.
 *
 * `https://api.shadeform.ai/v1`, com `X-API-KEY: <SHADEFORM_API_KEY>` (a chave mora só no `.env` da VPS).
 * Quatro chamadas: os tipos com o estoque (`GET /instances/types`), criar (`POST /instances/create`, com o
 * comando de início como script, que roda como root quando a VM fica ativa), olhar (`/instances/<id>/info`)
 * e apagar (`/instances/<id>/delete`). E o saldo (`GET /account`): a conta é pré-paga, e no zero a
 * Shadeform apaga as VMs sem aviso; abaixo de US$ 5, o Rende desliga as dele antes.
 *
 * O PRODUTO é o mesmo nome do catálogo (`gpu_4x_l40`, `catalog.ts`): a placa e quantas. Cada um pode
 * estar em várias nuvens e regiões; o estoque diz o preço da mais barata e em quantos lugares há. Na hora
 * de criar, a lista é lida de novo e vai a mais barata que não passa do preço que o admin viu
 * (`maxCents`); a nuvem que recusa (sem vaga) passa a vez para a próxima.
 *
 * Só VM (sem bare metal), só sob demanda (sem spot: pode ser tomada no meio do job) e só com Ubuntu 22.04 ou
 * 24.04. O C4D 2026 no Linux precisa do WebKit 4.0 (`libwebkit2gtk-4.0.so.37`) em quase todos os módulos, até
 * no que grava a imagem, e o 24.04 só tem o 4.1: lá, o script de montar (`setup-script.ts`) traz o 4.0 do 22.04.
 * O 22.04 tem a preferência (é o que o C4D conhece); o 24.04 é o da 8× RTX 5090, que só vem com ele.
 */

import { productName } from './catalog';
import { CloudProviderError, type CloudProvider } from './provider';

export const SHADEFORM_API = 'https://api.shadeform.ai/v1';

const TIMEOUT_MS = 30_000;

/** Quantas nuvens tentar na criação antes de desistir (cada recusa passa para a próxima mais barata). */
const LAUNCH_TRIES = 3;

/** A placa da Shadeform (`gpu_type`) → o fim do nome do produto do catálogo (`gpu_<n>x_<fim>`). */
const GPU_SUFFIX: Readonly<Record<string, string>> = {
  RTX6000Ada: '6000_ada',
  L40S: 'l40s',
  L40: 'l40',
  RTXPro6000: 'pro_6000_blackwell',
  RTX5090: 'rtx5090',
  RTX4090: 'rtx4090',
  A6000: 'a6000',
};

interface RawType {
  readonly cloud?: string;
  readonly shade_instance_type?: string;
  readonly gpu_type?: string;
  readonly num_gpus?: number;
  readonly hourly_price?: number;
  readonly deployment_type?: string;
  readonly configuration?: { readonly os_options?: readonly string[] };
  readonly availability?: ReadonlyArray<{ readonly region?: string; readonly available?: boolean; readonly rental_type?: string }>;
}

/** Um lugar onde o produto está livre agora. */
export interface ShadeformOffer {
  readonly product: string;
  readonly cents: number;
  readonly cloud: string;
  readonly region: string;
  readonly type: string;
  readonly os: string;
}

/** O Ubuntu da lista: o 22.04 (`ubuntu22.04_cuda12.6_shade_os`), senão o 24.04, o de CUDA mais novo; `null` sem eles. */
export function pickOs(options: readonly string[]): string | null {
  for (const release of ['ubuntu22.04', 'ubuntu24.04']) {
    const found = options.filter((option) => option.startsWith(release)).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0];
    if (found !== undefined) return found;
  }
  return null;
}

/** Os lugares livres agora, do mais barato para o mais caro. */
export function shadeformOffers(types: readonly RawType[]): ShadeformOffer[] {
  const offers: ShadeformOffer[] = [];
  for (const type of types) {
    const suffix = GPU_SUFFIX[type.gpu_type ?? ''];
    const gpus = type.num_gpus ?? 0;
    if (suffix === undefined || gpus < 1 || typeof type.hourly_price !== 'number' || type.deployment_type !== 'vm') continue;
    if (type.cloud === undefined || type.shade_instance_type === undefined) continue;
    const os = pickOs(type.configuration?.os_options ?? []);
    if (os === null) continue;
    for (const place of type.availability ?? []) {
      if (place.available !== true || place.region === undefined || (place.rental_type ?? 'on_demand') !== 'on_demand') continue;
      offers.push({ product: productName(suffix, gpus), cents: type.hourly_price, cloud: type.cloud, region: place.region, type: type.shade_instance_type, os });
    }
  }
  return offers.sort((a, b) => a.cents - b.cents || a.cloud.localeCompare(b.cloud) || a.region.localeCompare(b.region));
}

/** O comando de início vira o script que a Shadeform roda como root (em base64). */
export function launchScript(command: string): string {
  return Buffer.from(`#!/bin/bash\n${command}\n`, 'utf8').toString('base64');
}

interface ShadeformConfig {
  readonly apiKey: string;
  /** A base da API (`SHADEFORM_API_URL`, só para o dev com uma Shadeform de mentira); padrão: `SHADEFORM_API`. */
  readonly baseUrl?: string;
  /** A chave SSH cadastrada na Shadeform que entra na VM (para olhar à mão); sem ela, a padrão da conta. */
  readonly sshKeyId?: string;
  readonly fetch: typeof fetch;
}

/** A Shadeform do `.env` (`SHADEFORM_API_KEY`, `SHADEFORM_SSH_KEY_ID`), ou `undefined` sem a chave. */
export function shadeformFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): CloudProvider | undefined {
  const apiKey = env['SHADEFORM_API_KEY']?.trim();
  if (apiKey === undefined || apiKey === '') return undefined;
  const baseUrl = env['SHADEFORM_API_URL']?.trim();
  const sshKeyId = env['SHADEFORM_SSH_KEY_ID']?.trim();
  return shadeform({
    apiKey,
    fetch: globalThis.fetch,
    ...(baseUrl === undefined || baseUrl === '' ? {} : { baseUrl }),
    ...(sshKeyId === undefined || sshKeyId === '' ? {} : { sshKeyId }),
  });
}

export function shadeform(config: ShadeformConfig): CloudProvider {
  async function call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ status: number; data: unknown }> {
    let response: Response;
    try {
      response = await config.fetch(`${config.baseUrl ?? SHADEFORM_API}${path}`, {
        method,
        headers: { 'X-API-KEY': config.apiKey, Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new CloudProviderError(`Shadeform did not answer (${error instanceof Error ? error.message : String(error)}).`);
    }
    const text = await response.text();
    let data: unknown = null;
    try {
      data = text === '' ? null : JSON.parse(text);
    } catch {
      data = text;
    }
    return { status: response.status, data };
  }

  function failure(what: string, status: number, data: unknown): CloudProviderError {
    const said = typeof data === 'object' && data !== null ? ((data as { error?: unknown; message?: unknown }).error ?? (data as { message?: unknown }).message) : data;
    const detail = typeof said === 'string' && said.trim() !== '' ? `: ${said.trim().slice(0, 300)}` : '';
    return new CloudProviderError(`Shadeform refused to ${what} (HTTP ${status})${detail}.`, status);
  }

  async function offers(): Promise<ShadeformOffer[]> {
    const { status, data } = await call('GET', '/instances/types');
    if (status !== 200) throw failure('list the GPUs', status, data);
    return shadeformOffers((data as { instance_types?: RawType[] }).instance_types ?? []);
  }

  const provider: CloudProvider = {
    name: 'shadeform',

    async inventory() {
      const inventory: Record<string, { cents: number; available: number }> = {};
      for (const offer of await offers()) {
        const seen = inventory[offer.product];
        inventory[offer.product] = { cents: Math.min(seen?.cents ?? offer.cents, offer.cents), available: (seen?.available ?? 0) + 1 };
      }
      return inventory;
    },

    async launch(input) {
      const fits = (await offers()).filter((offer) => offer.product === input.product && offer.cents <= input.maxCents);
      if (fits.length === 0) throw new CloudProviderError('Shadeform has none of these GPUs free at this price right now.', 409);
      let last: CloudProviderError | null = null;
      for (const offer of fits.slice(0, LAUNCH_TRIES)) {
        const { status, data } = await call('POST', '/instances/create', {
          cloud: offer.cloud,
          region: offer.region,
          shade_instance_type: offer.type,
          shade_cloud: true,
          name: input.name,
          os: offer.os,
          launch_configuration: { type: 'script', script_configuration: { base64_script: launchScript(input.command) } },
          tags: ['rende'],
          ...(config.sshKeyId === undefined ? {} : { ssh_key_id: config.sshKeyId }),
        });
        if (status === 200 || status === 201) {
          const id = (data as { id?: unknown }).id;
          if (typeof id !== 'string' || id === '') throw new CloudProviderError('Shadeform created the VM but did not say its id.');
          return id;
        }
        last = failure(`create the VM on ${offer.cloud}`, status, data);
        // Sem vaga ou recusa da nuvem: a próxima. A chave errada ou o pedido torto não melhoram na próxima.
        if (status === 401 || status === 403) throw last;
      }
      throw last ?? new CloudProviderError('Shadeform did not create the VM.');
    },

    async instance(id) {
      const { status, data } = await call('GET', `/instances/${encodeURIComponent(id)}/info`);
      if (status === 404) return null;
      if (status !== 200) throw failure('show the VM', status, data);
      const vm = data as { id?: string; status?: string; ip?: string | null; cloud?: string; region?: string };
      const state = vm.status ?? 'unknown';
      // `deleting` já não cobra: para o Rende, a VM sumiu.
      if (state === 'deleted' || state === 'deleting') return null;
      const region = [vm.cloud, vm.region].filter((part) => part !== undefined && part !== '').join(' ');
      return { id: vm.id ?? id, status: state, ip: vm.ip ?? null, region: region === '' ? null : region };
    },

    async terminate(id) {
      const { status, data } = await call('POST', `/instances/${encodeURIComponent(id)}/delete`);
      if (status === 200 || status === 404) return;
      // 409: o estado não deixa apagar. Se ela já está saindo, está feito.
      if (status === 409 && (await provider.instance(id)) === null) return;
      throw failure('delete the VM', status, data);
    },

    async balanceCents() {
      const { status, data } = await call('GET', '/account');
      if (status !== 200) throw failure('show the account', status, data);
      // `"balance": "-0.3004490863"`, em dólares (texto).
      const dollars = Number((data as { balance?: unknown }).balance);
      if (!Number.isFinite(dollars)) throw new CloudProviderError('Shadeform did not say the account balance.');
      return Math.round(dollars * 100);
    },
  };
  return provider;
}
