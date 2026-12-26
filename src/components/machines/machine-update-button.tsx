'use client';

/**
 * "Update agent" numa linha de máquina (marco 8, só admin, Windows e Linux), com a confirmação colada
 * no botão: o agente para NA HORA o que estiver renderizando (o frame no meio é feito de novo depois;
 * os prontos ficam), baixa a versão nova do servidor e reinicia em até alguns minutos. Pedido feito e a
 * máquina ainda não voltou: "Updating…". Com a versão diferente da do servidor, o botão fica na cor
 * da marca. Na página da máquina (marco 9), o botão vem no tamanho dos outros (`size="md"`).
 */

import { useRouter } from 'next/navigation';

import { useToast } from '@/components/ui';
import { ConfirmPopover } from '@/components/ui/inline-popover';
import { pill } from '@/components/ui/pill';
import { messageOf, requestAgentUpdate } from '@/lib/client/api';

export function MachineUpdateButton({ id, name, available, pending, size = 'xs' }: { readonly id: string; readonly name: string; readonly available: boolean; readonly pending: boolean; readonly size?: 'xs' | 'md' }) {
  const router = useRouter();
  const toast = useToast();
  if (pending) return <span className={`whitespace-nowrap text-fg-tertiary ${size === 'md' ? 'flex h-[34px] items-center px-[6px] fs-12' : 'fs-11'}`}>Updating…</span>;
  return (
    <ConfirmPopover
      body="It stops what it is rendering right away (the frame in the middle renders again later, the finished ones stay), downloads the new agent and starts again in a few minutes."
      confirmLabel="Update agent"
      onConfirm={async () => {
        try {
          await requestAgentUpdate(id);
          router.refresh();
        } catch (caught) {
          toast.show({ message: messageOf(caught), tone: 'error' });
        }
      }}
      title={`Update the agent on ${name}?`}
      trigger="Update agent"
      triggerClassName={size === 'md' ? pill(available ? 'outlineBrand' : 'paper') : pill(available ? 'outlineBrand' : 'paper', 'xs')}
      triggerLabel={`Update the agent on ${name}`}
    />
  );
}
