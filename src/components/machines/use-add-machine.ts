'use client';

/**
 * O estado do "Add machine": o formulário (nome e tipo), o envio e, no fim, o token que a tela
 * mostra uma vez. Fechar a janela esquece o token e atualiza a lista.
 *
 * CLOUD (marco 11): escolher "Cloud" busca as placas da nuvem (`GET /api/machines/cloud`), sugere o
 * nome e a melhor placa que tem; o "Add machine" liga a VM e a janela vira o andamento da subida
 * (`setup`), sem token nenhum na tela: ele vai direto do servidor para a VM.
 */

import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { addCloudMachine, addMachine, getCloudOptions, messageOf, shutDownMachine } from '@/lib/client/api';
import { DEFAULT_PRODUCT, pickProduct, pickRecipes } from '@/lib/cloud/catalog';
import type { CloudOptions } from '@/lib/cloud/vms';


export type MachineKindChoice = 'TOWER' | 'CLOUD' | 'MAC';

export function useAddMachine() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<MachineKindChoice>('TOWER');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ name: string; token: string } | null>(null);
  const [cloud, setCloud] = useState<CloudOptions | null>(null);
  const [loadingCloud, setLoadingCloud] = useState(false);
  const [product, setProduct] = useState('');
  const [idle, setIdle] = useState(true);
  const [recipes, setRecipes] = useState<readonly string[]>([]);
  const [setup, setSetup] = useState<{ machineId: string; vmId: string; name: string } | null>(null);

  /** As placas de um provedor (sem ele, o padrão). Trocar de provedor mantém a placa, se o outro tem. */
  async function loadCloud(provider: string | null = null): Promise<void> {
    setLoadingCloud(true);
    setError(null);
    try {
      const options = await getCloudOptions(provider);
      setCloud(options);
      setProduct((current) => pickProduct(options.models, current || DEFAULT_PRODUCT) ?? '');
      setRecipes((current) => pickRecipes(options.renderers, current));
      setName((current) => (current.trim() === '' ? options.suggestedName : current));
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setLoadingCloud(false);
    }
  }

  function chooseKind(next: MachineKindChoice): void {
    setKind(next);
    setError(null);
    if (next === 'CLOUD' && cloud === null && !loadingCloud) void loadCloud();
  }

  const atLimit = cloud !== null && cloud.live >= cloud.max;

  async function submit(): Promise<void> {
    if (name.trim() === '') return setError('Give the machine a name.');
    setBusy(true);
    setError(null);
    try {
      if (kind === 'CLOUD') {
        if (product === '') return setError('Pick a GPU that is free right now.');
        const reply = await addCloudMachine({ name, product, provider: cloud?.provider ?? null, idleShutdown: idle, recipes });
        setSetup(reply);
        router.refresh();
      } else {
        const reply = await addMachine(name, kind);
        setCreated({ name: reply.machine.name, token: reply.token });
      }
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(false);
    }
  }

  /** "Cancel and shut down", no meio da subida. */
  async function cancelSetup(): Promise<void> {
    if (setup === null) return;
    setBusy(true);
    try {
      await shutDownMachine(setup.machineId);
      router.refresh();
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(false);
    }
  }

  function close(): void {
    setOpen(false);
    setName('');
    setKind('TOWER');
    setError(null);
    if (created !== null || setup !== null) router.refresh();
    setCreated(null);
    setSetup(null);
    setCloud(null);
    setProduct('');
    setIdle(true);
    setRecipes([]);
  }

  return {
    open,
    show: () => setOpen(true),
    close,
    name,
    setName,
    kind,
    setKind: chooseKind,
    busy,
    error,
    created,
    submit,
    cloud,
    loadingCloud,
    chooseProvider: (provider: string) => void loadCloud(provider),
    product,
    setProduct,
    idle,
    setIdle,
    recipes,
    setRecipes,
    atLimit,
    setup,
    cancelSetup,
  };
}
