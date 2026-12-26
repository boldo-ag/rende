'use client';

/**
 * "SHUT DOWN" de uma máquina na nuvem (marco 11, a tela 4 do canvas; só admin): a confirmação diz quanto
 * ela custa e o que acontece (o que renderiza volta para a fila, a licença da Maxon é devolvida, a VM é
 * apagada); depois, a mesma janela mostra os 2 passos do fim (`CloudProgressView`).
 */

import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { Dialog } from '@/components/ui';
import { pill, PillButton } from '@/components/ui/pill';
import { messageOf, shutDownMachine } from '@/lib/client/api';

import { CloudProgressView, useCloudProgress } from './cloud-progress';

/**
 * `available`: o botão aparece (a VM ligada, e ninguém mandou desligar ainda). O componente fica montado
 * mesmo sem ele, para a janela do andamento não sumir quando a lista se atualiza e o botão sai.
 */
export function MachineShutDownButton({
  id,
  name,
  vmId,
  rate,
  costNote,
  available,
}: {
  readonly id: string;
  readonly name: string;
  readonly vmId: string;
  readonly rate: string;
  readonly costNote: string;
  readonly available: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const { progress, error: progressError } = useCloudProgress(sent ? vmId : null);

  async function confirm(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await shutDownMachine(id);
      setSent(true);
      router.refresh();
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(false);
    }
  }

  function close(): void {
    setOpen(false);
    setError(null);
    if (sent) router.refresh();
    setSent(false);
  }

  return (
    <>
      {available ? (
        <button className={pill('paperDanger', 'xs')} onClick={() => setOpen(true)} type="button">
          Shut down
        </button>
      ) : null}
      <Dialog
        footer={
          sent ? (
            <PillButton onClick={close} tone="filled">
              Close
            </PillButton>
          ) : (
            <>
              <PillButton onClick={close} tone="quiet">
                Cancel
              </PillButton>
              <button className={pill('paperDanger')} disabled={busy} onClick={() => void confirm()} type="button">
                {busy ? 'Shutting down…' : 'Shut down'}
              </button>
            </>
          )
        }
        onClose={close}
        open={open}
        size="sm"
        title={sent ? `Shutting down ${name}` : `Shut down ${name}?`}
      >
        {sent ? (
          <CloudProgressView error={progressError} progress={progress} />
        ) : (
          <div className="flex flex-col gap-[10px] fs-12 leading-[1.5] text-fg-secondary">
            <p className="m-0">
              It stops costing {rate}. So far: {costNote.replace(' · ', ', ')}.
            </p>
            <p className="m-0">What it is rendering now goes back to the queue. The frames it already finished stay.</p>
            <p className="m-0">First the Maxon license goes back to the account, then the VM is deleted. Nothing on it is kept.</p>
            {error === null ? null : (
              <p className="m-0 text-destructive" role="alert">
                {error}
              </p>
            )}
          </div>
        )}
      </Dialog>
    </>
  );
}
