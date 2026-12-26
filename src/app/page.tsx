/**
 * `/` não é uma tela: é um encaminhamento para `/jobs`, a porta do painel.
 *
 * Quem não tem sessão não chega a ver `/jobs`: o `src/proxy.ts` intercepta antes, e o
 * `(app)/layout.tsx` confere a sessão no banco depois. Este arquivo não repete nenhuma das duas.
 */

import { redirect } from 'next/navigation';

export default function RootPage(): never {
  redirect('/jobs');
}
