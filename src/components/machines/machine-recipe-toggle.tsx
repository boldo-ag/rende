'use client';

/**
 * O SWITCH DE UM RENDERIZADOR NA PÁGINA DA MÁQUINA (21/12/2026, só admin): a máquina pega tarefa de job com a
 * receita, se o agente dela roda a receita. Desligar é o rollback da máquina: nada novo da receita sai para
 * ela, e o que já roda termina.
 */

import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { useToast } from '@/components/ui';
import { Toggle } from '@/components/ui/toggle';
import { messageOf, setMachineRecipe } from '@/lib/client/api';

export function MachineRecipeToggle({ id, recipeId, name, enabled, version, seen }: { readonly id: string; readonly recipeId: string; readonly name: string; readonly enabled: boolean; readonly version: string | null; readonly seen: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  async function change(on: boolean): Promise<void> {
    setBusy(true);
    try {
      await setMachineRecipe(id, recipeId, on);
      router.refresh();
    } catch (caught) {
      toast.show({ message: messageOf(caught), tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  const state = enabled ? 'On' : 'Off';
  const detail = !seen ? (enabled ? 'On (the agent does not run it)' : 'Off') : version === null ? state : `${state} · ${version}`;
  return (
    <Toggle ariaLabel={`Takes ${name} jobs`} disabled={busy} on={enabled} onChange={(on) => void change(on)}>
      <span className="fs-12 text-fg">{detail}</span>
    </Toggle>
  );
}
