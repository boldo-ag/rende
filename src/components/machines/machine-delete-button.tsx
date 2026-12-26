'use client';

/**
 * "Delete" numa linha de máquina (só admin, 14/10/2026), com a confirmação colada no botão. Quem decide
 * se ela some de verdade ou só sai da tela é o servidor (`removeMachine`, em `src/lib/machines/commands.ts`).
 */

import { useRouter } from 'next/navigation';

import { useToast } from '@/components/ui';
import { ConfirmPopover } from '@/components/ui/inline-popover';
import { pill } from '@/components/ui/pill';
import { messageOf, removeMachine } from '@/lib/client/api';

/** "Delete" (só admin): pede confirmação colada no botão. */
export function MachineDeleteButton({ id, name }: { readonly id: string; readonly name: string }) {
  const router = useRouter();
  const toast = useToast();
  return (
    <ConfirmPopover
      body="It leaves this list, its token stops working, and its render hours stay in Reports. Add a machine with the same name to bring it back."
      confirmLabel="Delete machine"
      onConfirm={async () => {
        try {
          await removeMachine(id);
          router.refresh();
        } catch (caught) {
          toast.show({ message: messageOf(caught), tone: 'error' });
        }
      }}
      title={`Delete ${name}?`}
      trigger="Delete"
      triggerClassName={pill('paperDanger', 'xs')}
      triggerLabel={`Delete ${name}`}
    />
  );
}
