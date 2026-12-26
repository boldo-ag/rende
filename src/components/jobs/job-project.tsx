'use client';

/**
 * O PROJETO DO PLANNER na página do job e no New job (marco 12): o nome e o prazo do render, e para o dono e o admin um
 * select para trocar (o Rende sugeriu pelo nome quando o job nasceu; aqui se corrige). É dele que os alertas
 * tiram o prazo. Sem a cópia do Planner no Rende, só o texto.
 */

import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { useToast } from '@/components/ui';
import { FIELD } from '@/components/ui/classes';
import { messageOf, setJobProject } from '@/lib/client/api';
import type { JobDetail } from '@/lib/jobs/read';

export function JobProject({ number, planner }: { readonly number: number; readonly planner: JobDetail['planner'] }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  // O valor fica aqui também: no New job, o rascunho para de ser pedido depois da análise.
  const [value, setValue] = useState(planner.code ?? '');
  if (planner.choices === null) return <>{planner.name === null ? '—' : `${planner.name}${planner.deadline === null ? '' : ` · ${planner.deadline}`}`}</>;
  const change = async (code: string): Promise<void> => {
    setBusy(true);
    try {
      await setJobProject(number, code === '' ? null : code);
      setValue(code);
      router.refresh();
    } catch (caught) {
      toast.show({ message: messageOf(caught), tone: 'error' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="flex min-w-0 flex-col gap-[3px]">
      <select aria-label="Planner project" className={`${FIELD} h-[30px] max-w-full fs-12`} disabled={busy} onChange={(event) => void change(event.currentTarget.value)} value={value}>
        <option value="">No project</option>
        {planner.choices.map((choice) => (
          <option key={choice.code} value={choice.code}>
            {choice.name}
          </option>
        ))}
      </select>
      {planner.deadline === null ? null : <span className="truncate fs-10.5 text-fg-tertiary">{planner.deadline}</span>}
    </span>
  );
}
