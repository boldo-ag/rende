'use client';

/**
 * O ANDAMENTO DE UMA MÁQUINA NA NUVEM (marco 11, as telas 2 e 4 do canvas): os 4 passos da subida (criar
 * a VM, instalar o C4D, ativar a licença, ligar o agente) e, quando alguém desliga, os 2 do fim (devolver
 * a licença, apagar a VM). Pergunta ao servidor a cada 3 s (`GET /api/machines/cloud/:vmId`) até a
 * máquina ficar pronta ou desligada. Fechar o diálogo não para nada.
 */

import { useEffect, useState } from 'react';

import { Icon } from '@/components/ui';
import { HINT_LOOSE } from '@/components/ui/classes';
import { getCloudProgress, messageOf } from '@/lib/client/api';
import type { CloudProgress, CloudProgressStep } from '@/lib/cloud/vms';

const EVERY_MS = 3000;

/** Pergunta a cada 3 s enquanto a VM anda (`vmId` nulo: não pergunta). */
export function useCloudProgress(vmId: string | null): { readonly progress: CloudProgress | null; readonly error: string | null } {
  const [progress, setProgress] = useState<CloudProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (vmId === null) return undefined;
    let stop = false;
    let timer: number | undefined;
    const ask = async (): Promise<void> => {
      try {
        const next = await getCloudProgress(vmId);
        if (stop) return;
        setProgress(next);
        setError(null);
        if (next.off || (next.ready && next.shutdown === null)) return;
      } catch (caught) {
        if (stop) return;
        setError(messageOf(caught));
      }
      timer = window.setTimeout(() => void ask(), EVERY_MS);
    };
    void ask();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [vmId]);
  return { progress, error };
}

function Step({ step, last }: { readonly step: CloudProgressStep; readonly last: boolean }) {
  return (
    <li className="flex gap-[14px]">
      <span className="flex flex-none flex-col items-center">
        {step.state === 'done' ? (
          <span className="flex size-[22px] items-center justify-center rounded-full bg-positive-soft text-positive">
            <Icon name="done" size={14} />
          </span>
        ) : step.state === 'doing' ? (
          <span className="flex size-[22px] items-center justify-center rounded-full border-2 border-brand">
            <span className="size-[8px] animate-pulse rounded-full bg-brand" />
          </span>
        ) : (
          <span className="size-[22px] rounded-full border-2 border-edge" />
        )}
        {last ? null : <span className="min-h-[16px] w-[2px] flex-1 bg-edge" />}
      </span>
      <span className={`flex flex-col gap-[2px] ${last ? 'pb-[4px]' : 'pb-[14px]'}`}>
        <span className={`fs-12 font-semibold ${step.state === 'todo' ? 'text-fg-tertiary' : 'text-fg'}`}>{step.label}</span>
        {step.detail === null ? null : <span className="fs-11 tabular-nums text-fg-tertiary">{step.detail}</span>}
      </span>
    </li>
  );
}

export function CloudProgressView({ progress, error }: { readonly progress: CloudProgress | null; readonly error: string | null }) {
  if (progress === null) return <p className={`m-0 ${HINT_LOOSE}`}>{error ?? 'Asking the cloud…'}</p>;
  const steps = progress.shutdown ?? progress.steps;
  return (
    <div className="flex flex-col gap-[14px]">
      <span className="fs-11.5 text-fg-tertiary">
        {progress.label}
        {progress.region === null ? '' : ` · ${progress.region}`} · {progress.rate} · {progress.cost} so far
      </span>
      <ol aria-label="Steps" className="m-0 flex list-none flex-col p-0">
        {steps.map((step, index) => (
          <Step key={step.label} last={index === steps.length - 1} step={step} />
        ))}
      </ol>
      {progress.failure === null ? null : (
        <p className="m-0 rounded-r10 bg-destructive-soft px-[12px] py-[10px] fs-11.5 leading-[1.5] text-destructive" role="alert">
          {progress.failure}
        </p>
      )}
      {progress.ready && progress.shutdown === null ? (
        <p className="m-0 rounded-r10 bg-positive-soft px-[12px] py-[10px] fs-11.5 leading-[1.5] text-positive">{progress.name} is ready. It takes jobs now.</p>
      ) : progress.off ? (
        <p className={`m-0 ${HINT_LOOSE}`}>
          {progress.name} is off. It cost {progress.cost}.
        </p>
      ) : (
        <p className="m-0 rounded-r10 bg-sunken px-[12px] py-[10px] fs-11.5 leading-[1.5] text-fg-secondary">You can close this. It keeps going, and the Machines list shows where it is.</p>
      )}
      {error === null ? null : <p className={`m-0 ${HINT_LOOSE}`}>Could not ask the server right now ({error}). Trying again.</p>}
    </div>
  );
}
