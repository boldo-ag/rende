/**
 * A casca de tudo que é autenticado.
 *
 * ESTA É A CAMADA QUE DE FATO AUTORIZA. O `src/proxy.ts` só pergunta "tem CARA de quem está
 * logado?" — um cookie forjado passa por lá. Aqui não passa: `getSessionUser()` lê a sessão do
 * banco (o hash do cookie, a validade, a pessoa desligada), e é esta leitura que decide.
 *
 * O grupo `(app)` não vira segmento de URL — `/jobs` continua sendo `/jobs`. Ele existe para que
 * `/signin` fique de fora da casca por ESTRUTURA, e não por uma lista de exceções que envelhece.
 *
 * A barra do topo mora aqui (em outro app nosso cada tela desenha a sua, por causa das migalhas), e a fila
 * dos toasts também: uma só para o painel inteiro (a ação do job que o servidor recusou aparece ali).
 * A saída é um POST comum: o `/api/conta/sair` do pacote da Conta, ou o `/api/auth/sign-out` do login próprio
 * (`signOutPath`, etapa 8b). O sininho dos alertas (marco 12) é lido
 * aqui também, para o admin.
 */

import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';

import { BackToSteps } from '@/components/first-steps/back-to-steps';
import { FarmProvider } from '@/components/farm-context';
import { TopBar } from '@/components/top-bar';
import { alertsBell } from '@/lib/alerts/read';
import { ToastProvider } from '@/components/ui';
import { accountLinks, sectionLinks } from '@/lib/auth/account-links';
import { signOutPath } from '@/lib/auth/mode';
import { roleLabel } from '@/lib/auth/roles';
import { getSessionUser } from '@/lib/auth/session';
import { farmOf } from '@/lib/farm';
import { firstSteps } from '@/lib/people/first-steps';
import { reportsVisible } from '@/lib/reports/machines';
import { requestCtx } from '@/lib/server/api';

export default async function AppLayout({ children }: { readonly children: ReactNode }) {
  const user = await getSessionUser();
  if (user === null) redirect('/signin');
  const ctx = await requestCtx();
  const [reports, bell, steps] = await Promise.all([reportsVisible(ctx), alertsBell(ctx), firstSteps(ctx)]);

  return (
    <FarmProvider farm={farmOf()}>
    <ToastProvider>
      <div className="ui-shell">
        <TopBar bell={bell} reports={reports} links={accountLinks(ctx)} sections={sectionLinks(ctx)} signOutPath={signOutPath()} user={{ name: user.name ?? user.email, email: user.email, role: roleLabel(user.role), photo: user.photo ?? null }} />
        <main className="min-h-0 flex-1 overflow-auto">
          {steps === null || steps.next === null ? null : <BackToSteps done={steps.done} total={steps.steps.length} />}
          {children}
        </main>
      </div>
    </ToastProvider>
    </FarmProvider>
  );
}
