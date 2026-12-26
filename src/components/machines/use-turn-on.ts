'use client';

/**
 * O estado do "Turn on" de uma máquina na nuvem desligada (16/10/2026): busca as placas do provedor da
 * última vez ao abrir (dá para trocar), deixa escolhida a placa da última vez (ou a mais parecida,
 * `pickProduct`), liga e acompanha a subida.
 * O desenho mora em `machine-turn-on-button.tsx`.
 */

import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { addCloudMachine, getCloudOptions, messageOf, shutDownMachine } from '@/lib/client/api';
import { DEFAULT_PRODUCT, pickProduct, pickRecipes, productLabel } from '@/lib/cloud/catalog';
import type { CloudOptions } from '@/lib/cloud/vms';

import { useCloudProgress } from './cloud-progress';

export function useTurnOn({ id, name, lastProduct, lastProvider, lastIdle, lastRecipes }: { readonly id: string; readonly name: string; readonly lastProduct: string | null; readonly lastProvider: string | null; readonly lastIdle: boolean; readonly lastRecipes: readonly string[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<CloudOptions | null>(null);
  const [product, setProduct] = useState('');
  const [idle, setIdle] = useState(lastIdle);
  const [recipes, setRecipes] = useState<readonly string[]>(lastRecipes);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [vmId, setVmId] = useState<string | null>(null);
  const { progress, error: progressError } = useCloudProgress(vmId);

  async function show(): Promise<void> {
    setOpen(true);
    setError(null);
    setOptions(null);
    setIdle(lastIdle);
    setRecipes(lastRecipes);
    await load(lastProvider, lastProduct ?? DEFAULT_PRODUCT);
  }

  /** As placas de um provedor, com a placa `wanted` escolhida (ou a mais parecida que ele tem). */
  async function load(provider: string | null, wanted: string): Promise<void> {
    setLoading(true);
    try {
      const loaded = await getCloudOptions(provider);
      setOptions(loaded);
      setRecipes((current) => pickRecipes(loaded.renderers, current));
      setProduct(pickProduct(loaded.models, wanted) ?? '');
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setLoading(false);
    }
  }

  /** Roda a ação com o botão travado; o erro vai para a janela. */
  async function act(work: () => Promise<void>): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await work();
      router.refresh();
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(false);
    }
  }

  function close(): void {
    setOpen(false);
    if (vmId !== null) router.refresh();
    setVmId(null);
  }

  const price = options?.models.flatMap((model) => model.sizes).find((size) => size.product === product)?.cents ?? null;
  const lastLabel = lastProduct === null ? null : productLabel(lastProduct);
  return {
    open,
    show: () => void show(),
    close,
    options,
    product,
    setProduct,
    idle,
    setIdle,
    recipes,
    setRecipes,
    busy,
    error,
    progress,
    progressError,
    started: vmId !== null,
    price,
    atLimit: options !== null && options.live >= options.max,
    /** A placa da última vez está em falta: a frase do aviso. */
    swapped: lastLabel !== null && product !== '' && product !== lastProduct ? `${lastLabel} is out of stock right now. Picked ${productLabel(product) ?? 'another GPU'} instead: check the price.` : null,
    loading,
    chooseProvider: (provider: string) => void load(provider, product || lastProduct || DEFAULT_PRODUCT),
    canStart: !busy && !loading && options !== null && options.unavailable === null && !(options.live >= options.max) && price !== null,
    turnOn: () => void act(async () => setVmId((await addCloudMachine({ name, product, provider: options?.provider ?? null, idleShutdown: idle, recipes })).vmId)),
    cancel: () => void act(async () => void (await shutDownMachine(id))),
  };
}
