/** O login por um servidor de contas externo: esta instalação não tem (`conta-porta.ts`). */

import type { ContaWeb } from '@/lib/auth/conta-porta';

export function contaDoRende(): ContaWeb | null {
  return null;
}
