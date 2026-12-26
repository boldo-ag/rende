'use client';

/**
 * AS AÇÕES DO JOB, para o dono e o admin: renderizar o rascunho já analisado ("Render 331 frames",
 * as duas etapas de 14/10/2026), pausar ou retomar, repetir as
 * falhas, a prioridade, cancelar e apagar (marco 6). Quais aparecem vem pronto de
 * `src/lib/jobs/read.ts` (a mesma conta que a trava do comando faz). Cancelar e apagar pedem
 * confirmação num popover colado no botão; apagou, a tela volta para a lista.
 */

import { useRouter } from 'next/navigation';

import { useFarm } from '@/components/farm-context';
import { Icon, useToast } from '@/components/ui';
import { ConfirmPopover } from '@/components/ui/inline-popover';
import { pill, PillButton } from '@/components/ui/pill';
import { deleteJob, markNotCompanyWork, messageOf } from '@/lib/client/api';
import { companyLabel } from '@/lib/farm';
import type { JobActions as Actions } from '@/lib/jobs/read';

import { PriorityPopover } from './priority-popover';
import { useJobAction } from './use-job-action';

export function JobActions({ number, priority, actions }: { readonly number: number; readonly priority: number; readonly actions: Actions }) {
  const { busy, run } = useJobAction(number);
  const router = useRouter();
  const toast = useToast();
  const farm = useFarm();
  const company = companyLabel(farm);
  const waiting = busy !== null;

  async function notCompany(): Promise<void> {
    try {
      await markNotCompanyWork(number);
      router.refresh();
    } catch (caught) {
      toast.show({ message: messageOf(caught), tone: 'error' });
    }
  }

  async function remove(): Promise<void> {
    try {
      await deleteJob(number);
      router.push('/jobs');
      router.refresh();
    } catch (caught) {
      toast.show({ message: messageOf(caught), tone: 'error' });
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-[6px]">
      {actions.submit ? (
        <PillButton disabled={waiting} onClick={() => void run('submit')} title={actions.renderWarning ?? undefined} tone="filled">
          <Icon name="resume" size={13} />
          {actions.renderLabel}
        </PillButton>
      ) : null}
      {actions.pause ? (
        <PillButton disabled={waiting} onClick={() => void run('pause')}>
          <Icon name="pause" size={13} />
          Pause
        </PillButton>
      ) : null}
      {actions.resume ? (
        <PillButton disabled={waiting} onClick={() => void run('resume')} tone="filled">
          <Icon name="resume" size={13} />
          Resume
        </PillButton>
      ) : null}
      {actions.retry ? (
        <PillButton disabled={waiting} onClick={() => void run('retry')}>
          <Icon name="retry" size={13} />
          Retry failed
        </PillButton>
      ) : null}
      {actions.priority ? <PriorityPopover ceiling={actions.priorityCeiling} number={number} priority={priority} /> : null}
      {actions.cancel ? (
        <ConfirmPopover
          body="Queued tasks are dropped, and machines stop the tasks they are rendering."
          confirmLabel="Cancel job"
          onConfirm={() => run('cancel')}
          title="Cancel this job?"
          trigger="Cancel"
          triggerClassName={pill('paperDanger')}
          triggerLabel="Cancel job"
        />
      ) : null}
      {actions.notCompanyWork ? (
        <ConfirmPopover
          body="The job becomes personal: it leaves the lessor's payment and runs on their machines only."
          confirmLabel={`Not ${company} work`}
          onConfirm={notCompany}
          title={`Job #${number} is not ${company} work?`}
          trigger={`Not ${company} work`}
          triggerClassName={pill('paper')}
          triggerLabel={`Mark as not ${company} work`}
        />
      ) : null}
      {actions.delete ? (
        <ConfirmPopover
          body={`The job and its frames leave the farm for good.${farm.drive ? ' Files already delivered to Drive stay there.' : ''}`}
          confirmLabel="Delete job"
          onConfirm={remove}
          title={`Delete job #${number}?`}
          trigger="Delete"
          triggerClassName={pill('paperDanger')}
          triggerLabel="Delete job"
        />
      ) : null}
    </div>
  );
}
