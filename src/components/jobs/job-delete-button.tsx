'use client';

/**
 * "Delete" na lista de jobs (14/10/2026), na linha da tabela ou no cartão: só aparece para o job
 * pausado, cancelado ou feito, para o dono ou o admin (`JobRow.canDelete`). Pede confirmação colada no
 * botão. Na linha, cinza (21/10/2026, o time: o "Drive" chama mais atenção, o apagar menos). O job some da lista e os frames saem da farm; as horas dele continuam no relatório
 * (`deleteJob`, em `src/lib/jobs/commands.ts`).
 */

import { useRouter } from 'next/navigation';

import { useFarm } from '@/components/farm-context';
import { Icon, useToast } from '@/components/ui';
import { ConfirmPopover } from '@/components/ui/inline-popover';
import { pill, roundButton } from '@/components/ui/pill';
import { deleteJob, messageOf } from '@/lib/client/api';

export function JobDeleteButton({ number, variant }: { readonly number: number; readonly variant: 'row' | 'card' }) {
  const farm = useFarm();
  const router = useRouter();
  const toast = useToast();
  return (
    <ConfirmPopover
      body={`The job and its frames leave the farm.${farm.drive ? ' Files already delivered to Drive stay there.' : ''} Its render hours stay in Reports.`}
      confirmLabel="Delete job"
      onConfirm={async () => {
        try {
          await deleteJob(number);
          router.refresh();
        } catch (caught) {
          toast.show({ message: messageOf(caught), tone: 'error' });
        }
      }}
      title={`Delete job #${number}?`}
      trigger={variant === 'row' ? 'Delete' : <Icon name="remove" size={13} />}
      triggerClassName={variant === 'row' ? pill('mutedDanger', 'xs') : roundButton(28, 'paper')}
      triggerLabel={`Delete job #${number}`}
    />
  );
}
