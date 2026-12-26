'use client';

/**
 * "WHO CAN USE IT" de um renderizador (22/12/2026, etapa 7): desligado, só admin ou todos. Mudar pede confirmação,
 * com o que acontece: ligar deixa as máquinas rodarem os comandos dela; desligar deixa os jobs dela esperando.
 */

import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { Dialog } from '@/components/ui';
import { HINT_LOOSE, SECTION_TITLE } from '@/components/ui/classes';
import { PillButton } from '@/components/ui/pill';
import { Segmented } from '@/components/ui/segmented';
import { messageOf, setRecipeAccess } from '@/lib/client/api';
import { accessChange, ACCESS_OPTIONS } from '@/lib/recipes/labels';

type Access = (typeof ACCESS_OPTIONS)[number]['value'];

export function RendererAccess({ id, name, access, jobs }: { readonly id: string; readonly name: string; readonly access: Access; readonly jobs: number }) {
  const router = useRouter();
  const [wanted, setWanted] = useState<Access | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = wanted === null ? null : accessChange({ id, name, jobs, to: wanted });

  async function confirm(): Promise<void> {
    if (wanted === null) return;
    setBusy(true);
    setError(null);
    try {
      await setRecipeAccess(id, wanted);
      setWanted(null);
      router.refresh();
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex flex-col gap-[12px] rounded-surface bg-card px-[20px] py-[18px]">
      <h2 className={SECTION_TITLE}>Who can use it</h2>
      <Segmented label="Who can use it" onChange={(value) => (value === access ? undefined : setWanted(value))} options={ACCESS_OPTIONS} value={access} />
      <p className={`m-0 ${HINT_LOOSE}`}>{jobs === 0 ? 'No job is waiting for it or using it now.' : `${jobs === 1 ? '1 job is' : `${jobs} jobs are`} waiting for it or using it now.`}</p>
      <Dialog
        footer={
          <>
            <PillButton onClick={() => setWanted(null)} tone="quiet">
              Cancel
            </PillButton>
            <PillButton disabled={busy} onClick={() => void confirm()} tone={change?.danger === true ? 'paperDanger' : 'filled'}>
              {busy ? 'Changing…' : (change?.button ?? 'Change')}
            </PillButton>
          </>
        }
        onClose={() => setWanted(null)}
        open={wanted !== null}
        size="sm"
        title={change?.title ?? 'Who can use it'}
      >
        <p className="m-0 fs-12 leading-[1.6] text-fg-secondary">{change?.body}</p>
        {error === null ? null : (
          <p className="m-0 mt-[10px] fs-11.5 text-destructive" role="alert">
            {error}
          </p>
        )}
      </Dialog>
    </section>
  );
}
