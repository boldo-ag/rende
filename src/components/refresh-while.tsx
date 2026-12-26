'use client';

/**
 * A tela de servidor que quer se atualizar sozinha põe isto no meio do JSX: enquanto `active`, a
 * página é pedida de novo a cada `ms` (`use-refresh-while.ts`). Não desenha nada.
 */

import { useRefreshWhile } from './use-refresh-while';

export function RefreshWhile({ active, ms = 5000 }: { readonly active: boolean; readonly ms?: number }) {
  useRefreshWhile(active, ms);
  return null;
}
