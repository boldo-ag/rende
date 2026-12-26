'use client';

/**
 * Atualiza a página (`router.refresh()`) a cada `ms` enquanto `active` — e para quando deixa de
 * estar (copiado de outro app nosso, `src/components/use-refresh-while.ts`). É como a lista de jobs mostra
 * o progresso andar sem F5: o servidor manda o estado novo, nenhum estado duplicado aqui.
 *
 * SÓ COM INTERNET: sem ela, o Next não consegue o estado novo e desiste RECARREGANDO A PÁGINA
 * INTEIRA. Sem internet, espera; a próxima volta do relógio, já com ela, atualiza.
 */

import { useRouter } from 'next/navigation';
import { useCallback, useEffect } from 'react';

/** O `router.refresh()` que não faz nada sem internet. */
export function useOnlineRefresh(): () => void {
  const router = useRouter();
  return useCallback(() => {
    if (navigator.onLine) router.refresh();
  }, [router]);
}

export function useRefreshWhile(active: boolean, ms = 5000): void {
  const refresh = useOnlineRefresh();
  useEffect(() => {
    if (!active) return undefined;
    const timer = window.setInterval(refresh, ms);
    return () => window.clearInterval(timer);
  }, [active, ms, refresh]);
}
