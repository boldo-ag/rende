'use client';

/**
 * O estado da tela "Use Rende in Claude" (16/10/2026): criar um token pessoal (o valor aparece uma vez, com o
 * comando do Claude Code pronto) e revogar os que existem. A lista vem do servidor; depois de mexer, atualiza.
 */

import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { createApiToken, messageOf, revokeApiToken } from '@/lib/client/api';

export function useApiTokens() {
  const router = useRouter();
  const [name, setName] = useState('Claude Code');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);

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

  return {
    name,
    setName,
    busy,
    error,
    created,
    create: () => void act(async () => setCreated((await createApiToken(name)).token)),
    revoke: (id: string) => void act(async () => void (await revokeApiToken(id))),
    forget: () => setCreated(null),
  };
}
