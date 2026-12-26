/**
 * A MASSED COMPUTE PELA API REST (marco 11) — a primeira implementação da porta (`provider.ts`). Ficou sem
 * máquinas em 29/10/2026; com as duas chaves no `.env`, a Shadeform (`shadeform.ts`) tem a preferência.
 *
 * `https://vm.massedcompute.com/api/v1`, com `Authorization: Bearer <MASSED_API_KEY>` (a chave mora só
 * no `.env` da VPS). Quatro chamadas: o estoque, criar, olhar e apagar uma VM. A imagem é a 84 (Ubuntu
 * 22.04 com o driver da NVIDIA), a mesma dos testes de 12 a 15/10; a região é `any`.
 *
 * A regra recebe a porta como argumento; o teste passa uma de mentira (`tests/support/fake-cloud.ts`).
 * Este é o único arquivo que fala com a Massed.
 */

import { CloudProviderError, type CloudProvider } from './provider';

export const MASSED_API = 'https://vm.massedcompute.com/api/v1';

/** O Ubuntu Server 22.04 com o driver da NVIDIA e o Docker. */
export const MASSED_IMAGE_ID = 84;

const TIMEOUT_MS = 30_000;

interface MassedConfig {
  readonly apiKey: string;
  /** A base da API (`MASSED_API_URL`, só para o dev com uma Massed de mentira); padrão: `MASSED_API`. */
  readonly baseUrl?: string;
  /** Os nomes das chaves SSH cadastradas na Massed que entram na VM (para olhar à mão). */
  readonly sshKeys: readonly string[];
  readonly fetch: typeof fetch;
}

/** A Massed do `.env` (`MASSED_API_KEY`, `MASSED_SSH_KEYS` separadas por vírgula), ou `undefined` sem a chave. */
export function massedFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): CloudProvider | undefined {
  const apiKey = env['MASSED_API_KEY']?.trim();
  if (apiKey === undefined || apiKey === '') return undefined;
  const sshKeys = (env['MASSED_SSH_KEYS'] ?? '')
    .split(',')
    .map((key) => key.trim())
    .filter((key) => key !== '');
  const baseUrl = env['MASSED_API_URL']?.trim();
  return massed({ apiKey, sshKeys, fetch: globalThis.fetch, ...(baseUrl === undefined || baseUrl === '' ? {} : { baseUrl }) });
}

export function massed(config: MassedConfig): CloudProvider {
  async function call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ status: number; data: unknown }> {
    let response: Response;
    try {
      response = await config.fetch(`${config.baseUrl ?? MASSED_API}${path}`, {
        method,
        headers: { Authorization: `Bearer ${config.apiKey}`, Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new CloudProviderError(`Massed did not answer (${error instanceof Error ? error.message : String(error)}).`);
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
    const said = typeof data === 'object' && data !== null ? ((data as { message?: unknown; error?: unknown }).message ?? (data as { error?: unknown }).error) : data;
    const detail = typeof said === 'string' && said.trim() !== '' ? `: ${said.trim().slice(0, 300)}` : '';
    return new CloudProviderError(`Massed refused to ${what} (HTTP ${status})${detail}.`, status);
  }

  return {
    name: 'massed',

    async inventory() {
      const { status, data } = await call('GET', '/gpu-inventory');
      if (status !== 200) throw failure('list the GPUs', status, data);
      const raw = (data as { gpu_inventory?: Record<string, { instance_type?: { price_cents_per_hour?: number }; capacity_available?: number }> }).gpu_inventory ?? {};
      const inventory: Record<string, { cents: number; available: number }> = {};
      for (const [product, item] of Object.entries(raw)) {
        const cents = item.instance_type?.price_cents_per_hour;
        if (typeof cents !== 'number') continue;
        inventory[product] = { cents, available: typeof item.capacity_available === 'number' ? item.capacity_available : 0 };
      }
      return inventory;
    },

    async launch(input) {
      const { status, data } = await call('POST', '/instance/launch', {
        imageId: MASSED_IMAGE_ID,
        productName: input.product,
        regionName: 'any',
        instanceName: input.name,
        command: input.command,
        ...(config.sshKeys.length === 0 ? {} : { sshKeys: [...config.sshKeys] }),
      });
      if (status !== 200 && status !== 201 && status !== 202) throw failure('create the VM', status, data);
      const id = (data as { response?: unknown }).response;
      if (typeof id !== 'string' || id === '') throw new CloudProviderError('Massed created the VM but did not say its id.');
      return id;
    },

    async instance(id) {
      const { status, data } = await call('GET', `/instance/${encodeURIComponent(id)}`);
      if (status === 404) return null;
      if (status !== 200) throw failure('show the VM', status, data);
      // A documentação diz `runningInstance` (uma); a API de verdade devolve `runningInstances` (uma lista com
      // ela), visto no primeiro teste com VM de verdade (16/10/2026). Lê as duas.
      type RawVm = { uuid?: string; status?: string; ip?: string | null; region?: { name?: string; description?: string } | null };
      const body = data as { runningInstance?: RawVm | null; runningInstances?: RawVm[] | null };
      const vm = body.runningInstance ?? body.runningInstances?.find((item) => item.uuid === id) ?? (body.runningInstances?.length === 1 ? body.runningInstances[0] : undefined);
      if (vm === undefined || vm === null) return null;
      const state = vm.status ?? 'unknown';
      if (/terminat/iu.test(state)) return null;
      return { id: vm.uuid ?? id, status: state, ip: vm.ip ?? null, region: vm.region?.description ?? vm.region?.name ?? null };
    },

    async terminate(id) {
      const { status, data } = await call('POST', '/instance/terminate', { instanceUuids: [id] });
      if (status === 404) return;
      if (status !== 200 && status !== 202) throw failure('delete the VM', status, data);
    },
  };
}
