'use client';

/**
 * MUDAR A PRIORIDADE, num popover colado no botão (o jeito do `NamePopover`, sem modal): um número
 * de 0 até o teto de quem olha (ARTIST até 75; de 76 a 100 é a faixa urgente, de admin). O
 * servidor confere de novo (`setJobPriority`).
 */

import { Popover } from '@heroui/react';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';

import { FIELD, HINT_LOOSE } from '@/components/ui/classes';
import { MENU_POPOVER } from '@/components/ui/menu';
import { pill } from '@/components/ui/pill';
import { messageOf, setJobPriority } from '@/lib/client/api';

interface PriorityProps {
  readonly number: number;
  readonly priority: number;
  readonly ceiling: number;
}

function PriorityForm({ number, priority, ceiling, onDone }: PriorityProps & { readonly onDone: () => void }) {
  const router = useRouter();
  const [value, setValue] = useState(String(priority));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(event: FormEvent): Promise<void> {
    event.preventDefault();
    const next = Number(value);
    if (!Number.isInteger(next) || next < 0 || next > ceiling) return setError(`Use a whole number from 0 to ${ceiling}.`);
    setBusy(true);
    try {
      await setJobPriority(number, next);
      router.refresh();
      onDone();
    } catch (caught) {
      setError(messageOf(caught));
      setBusy(false);
    }
  }

  return (
    <form className="flex flex-col gap-[8px]" noValidate onSubmit={(event) => void save(event)}>
      <input aria-label="Priority" autoFocus className={`${FIELD} h-[36px] fs-12 tabular-nums`} inputMode="numeric" max={ceiling} min={0} onChange={(event) => setValue(event.currentTarget.value)} type="number" value={value} />
      <span className={`px-[4px] ${HINT_LOOSE}`}>{ceiling < 100 ? `0 to ${ceiling}. ${ceiling + 1} to 100 is the urgent range, for admins.` : '0 to 100. 76 to 100 is the urgent range.'}</span>
      {error === null ? null : (
        <span className="px-[4px] fs-10.5 text-destructive" role="alert">
          {error}
        </span>
      )}
      <span className="flex justify-end gap-[6px]">
        <button className={pill('quiet', 'sm')} onClick={onDone} type="button">
          Cancel
        </button>
        <button className={pill('filled', 'sm')} disabled={busy} type="submit">
          {busy ? 'Saving…' : 'Save'}
        </button>
      </span>
    </form>
  );
}

export function PriorityPopover(props: PriorityProps) {
  const [open, setOpen] = useState(false);
  return (
    <Popover isOpen={open} onOpenChange={setOpen}>
      <Popover.Trigger aria-label="Change priority" className={pill('paper')}>
        Priority {props.priority}
      </Popover.Trigger>
      <Popover.Content className={`${MENU_POPOVER} w-[260px] p-[10px]`} offset={6} placement="bottom end">
        <Popover.Dialog aria-label="Priority" className="outline-none">
          {open ? <PriorityForm {...props} onDone={() => setOpen(false)} /> : null}
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
  );
}
