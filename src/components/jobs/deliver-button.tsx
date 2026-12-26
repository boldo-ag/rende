'use client';

/**
 * O BOTÃO DE PEDIR A ENTREGA NO DRIVE (0.9.0), do dono e do admin: "Deliver to Drive", "Deliver
 * again" ou "Deliver saved frames" (o rótulo vem pronto de `src/lib/jobs/read.ts`). Chama a API,
 * atualiza a tela e, se o servidor recusar, mostra a frase dele num toast.
 */

import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { Icon, useToast } from '@/components/ui';
import { PillButton } from '@/components/ui/pill';
import { messageOf, requestDelivery } from '@/lib/client/api';

export function DeliverButton({ number, label }: { readonly number: number; readonly label: string }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = async (): Promise<void> => {
    setBusy(true);
    try {
      await requestDelivery(number);
      toast.show({ message: 'Asked to deliver to Drive. It starts in a few seconds.', tone: 'success' });
      router.refresh();
    } catch (caught) {
      toast.show({ message: messageOf(caught), tone: 'error' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <PillButton disabled={busy} onClick={() => void run()}>
      <Icon name="deliver" size={13} />
      {label}
    </PillButton>
  );
}
