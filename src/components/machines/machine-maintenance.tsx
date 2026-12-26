'use client';

/**
 * A MANUTENÇÃO NA PÁGINA DA MÁQUINA (marco 9, só admin): "Restart machine" (com a confirmação colada no
 * botão: o agente para na hora o que renderiza e reinicia o computador), "Clean cache" (apaga o cache sem
 * uso e os crashes velhos do C4D) e o log do agente ("Show agent log": o fim do log chega no próximo
 * estado, em até 30 s). Pedido feito: o botão vira o "…ing" até o agente atender. A página se atualiza
 * sozinha enquanto espera (`active` em `src/lib/machines/detail.ts`).
 */

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

import { Icon, useToast } from '@/components/ui';
import { HINT_LOOSE } from '@/components/ui/classes';
import { ConfirmPopover } from '@/components/ui/inline-popover';
import { pill } from '@/components/ui/pill';
import { messageOf, requestMachineMaintenance } from '@/lib/client/api';

type Action = 'restart' | 'clean' | 'log';

function useMaintenance(id: string): { readonly busy: Action | null; readonly ask: (action: Action) => Promise<void> } {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState<Action | null>(null);
  return {
    busy,
    ask: async (action) => {
      setBusy(action);
      try {
        await requestMachineMaintenance(id, action);
        router.refresh();
      } catch (caught) {
        toast.show({ message: messageOf(caught), tone: 'error' });
      } finally {
        setBusy(null);
      }
    },
  };
}

const WAITING = 'flex h-[34px] items-center gap-[7px] whitespace-nowrap px-[6px] fs-12 text-fg-tertiary';

export function MachineRestartButton({ id, name, pending }: { readonly id: string; readonly name: string; readonly pending: boolean }) {
  const { ask } = useMaintenance(id);
  if (pending) return <span className={WAITING}>Restarting…</span>;
  return (
    <ConfirmPopover
      body="The agent stops what it is rendering right away (the frame in the middle renders again later, the finished ones stay) and the computer restarts (Windows waits 10 seconds). The agent starts again by itself after the boot."
      confirmLabel="Restart"
      onConfirm={() => ask('restart')}
      title={`Restart ${name}?`}
      trigger={
        <>
          <Icon name="retry" size={13} />
          Restart machine
        </>
      }
      triggerClassName={pill('paper')}
      triggerLabel={`Restart ${name}`}
    />
  );
}

export function MachineCleanButton({ id, pending }: { readonly id: string; readonly pending: boolean }) {
  const { busy, ask } = useMaintenance(id);
  if (pending) return <span className={WAITING}>Cleaning…</span>;
  return (
    <button className={pill('paper')} disabled={busy !== null} onClick={() => void ask('clean')} title="Deletes the cached scenes no task is using and the old C4D crash reports" type="button">
      <Icon name="remove" size={13} />
      Clean cache
    </button>
  );
}

/** O log do agente: o botão que pede, e o texto (rolado até o fim, onde está o mais novo). */
export function AgentLog({ id, log, disabled }: { readonly id: string; readonly log: { readonly pending: boolean; readonly text: string | null; readonly at: string | null }; readonly disabled: boolean }) {
  const { busy, ask } = useMaintenance(id);
  const box = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (box.current !== null) box.current.scrollTop = box.current.scrollHeight;
  }, [log.text]);
  return (
    <div className="flex flex-col gap-[12px]">
      <div className="flex flex-wrap items-center gap-[12px]">
        {log.pending ? (
          <span className={WAITING}>Waiting for the agent… (up to 30 s)</span>
        ) : (
          <button className={pill('paper', 'sm')} disabled={busy !== null || disabled} onClick={() => void ask('log')} type="button">
            <Icon name="document" size={13} />
            {log.text === null ? 'Show agent log' : 'Refresh log'}
          </button>
        )}
        {log.at === null ? null : <span className="fs-11.5 text-fg-tertiary">From {log.at}</span>}
      </div>
      {log.text === null ? (
        <p className={`m-0 ${HINT_LOOSE}`}>The end of the agent log (about the last 200 KB) shows up here.</p>
      ) : (
        <pre className="m-0 max-h-[520px] overflow-auto whitespace-pre-wrap break-all rounded-r12 bg-sunken px-[14px] py-[12px] font-mono fs-11 leading-[1.5] text-fg-secondary" ref={box}>
          {log.text}
        </pre>
      )}
    </div>
  );
}
