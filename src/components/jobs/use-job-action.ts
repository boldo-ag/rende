'use client';

/**
 * Rodar uma ação do job a partir de um botão: chama a API, atualiza a tela e, se o servidor
 * recusar (o job terminou no meio, a pessoa não é dona), mostra a frase dele num toast. `busy`
 * diz qual ação está em voo, para o botão dela esperar.
 */

import { useRouter } from 'next/navigation';
import { useCallback, useState } from 'react';

import { useToast } from '@/components/ui';
import { messageOf, runJobAction } from '@/lib/client/api';
import type { JobAction } from '@/lib/jobs/status';

export function useJobAction(number: number): { readonly busy: JobAction | null; readonly run: (action: JobAction) => Promise<void> } {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState<JobAction | null>(null);
  const run = useCallback(
    async (action: JobAction) => {
      setBusy(action);
      try {
        await runJobAction(number, action);
        router.refresh();
      } catch (caught) {
        toast.show({ message: messageOf(caught), tone: 'error' });
      } finally {
        setBusy(null);
      }
    },
    [number, router, toast],
  );
  return { busy, run };
}
