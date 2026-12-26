'use client';

/**
 * O envio das telas do login próprio (etapa 8b): manda, e quando a porta abre recarrega a página inteira em `to`. O
 * cookie é `HttpOnly`: só um pedido novo ao servidor o leva.
 */

import { useState } from 'react';

import { messageOf, openDoor } from '@/lib/client/api';

export function useDoor(door: 'sign-in' | 'setup' | 'accept' | 'password', to: string) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(body: Readonly<Record<string, string | undefined>>): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await openDoor(door, body);
      window.location.assign(to);
    } catch (caught) {
      setError(messageOf(caught));
      setBusy(false);
    }
  }

  return { busy, error, submit: (body: Readonly<Record<string, string | undefined>>) => void submit(body) };
}
