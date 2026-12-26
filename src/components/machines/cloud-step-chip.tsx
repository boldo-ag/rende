'use client';

/**
 * O SELO DO PASSO DA NUVEM (20/11/2026, pedido do time): na subida ("Setting up 2/4") e no desligar
 * ("Shutting down"), o selo do status vira botão e reabre a janela do andamento (`CloudProgressView`), a mesma
 * do "Add machine", do "Turn on" e do "Shut down". Antes, quem fechava a janela não tinha como voltar a ela.
 *
 * O componente fica montado mesmo quando o passo acaba e o selo volta a ser o status da máquina: a janela
 * aberta não some quando a lista se atualiza, e mostra "is ready" ou "is off" no fim.
 */

import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { Chip, Dialog } from '@/components/ui';
import { PillButton } from '@/components/ui/pill';
import type { Tone } from '@/lib/jobs/labels';

import { CloudProgressView, useCloudProgress } from './cloud-progress';

export function CloudStepChip({
  name,
  vmId,
  label,
  tone,
  step,
  shuttingDown,
}: {
  readonly name: string;
  readonly vmId: string;
  readonly label: string;
  readonly tone: Tone;
  /** Há um passo andando (subida ou desligar): o selo abre a janela. */
  readonly step: boolean;
  readonly shuttingDown: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const { progress, error } = useCloudProgress(open ? vmId : null);
  const [title, setTitle] = useState('');

  function show(): void {
    setTitle(shuttingDown ? `Shutting down ${name}` : `Setting up ${name}`);
    setOpen(true);
  }

  function close(): void {
    setOpen(false);
    router.refresh();
  }

  return (
    <>
      {step ? (
        <button aria-label={`${label}: show the steps of ${name}`} className="cursor-pointer rounded-full border-0 bg-transparent p-0 hover:opacity-80" onClick={show} title="Show the steps" type="button">
          <Chip dot tone={tone}>
            {label}
          </Chip>
        </button>
      ) : (
        <Chip dot tone={tone}>
          {label}
        </Chip>
      )}
      <Dialog
        footer={
          <PillButton onClick={close} tone="filled">
            Close
          </PillButton>
        }
        onClose={close}
        open={open}
        size="sm"
        title={title}
      >
        <CloudProgressView error={error} progress={progress} />
      </Dialog>
    </>
  );
}
