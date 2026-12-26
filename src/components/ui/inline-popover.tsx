'use client';

/**
 * OS PEQUENOS PEDIDOS SEM MODAL (regra 2 do redesenho de 10/10/2026: "Sem modal… menus são
 * popovers leves ancorados no botão"): dar nome (renomear um arquivo ou uma pasta) e confirmar o
 * que apaga (apagar uma pasta, Delete forever, Empty trash). Abrem colados no botão que pediu, no
 * mesmo desenho dos menus — `elevado`, canto 14, a sombra do popover — e somem com Esc ou com o
 * clique fora.
 */

import { Popover } from '@heroui/react';
import { useState, type FormEvent, type ReactNode } from 'react';

import { messageOf } from '@/lib/client/api';

import { FIELD } from './classes';
import { MENU_POPOVER } from './menu';
import { pill } from './pill';

type Placement = 'bottom end' | 'bottom start' | 'top end' | 'top start';

interface TriggerProps {
  readonly trigger: ReactNode;
  readonly triggerClassName: string;
  readonly triggerLabel: string;
  readonly placement?: Placement;
}

export interface NamePopoverProps extends TriggerProps {
  readonly label: string;
  readonly initial: string;
  readonly saveLabel: string;
  readonly maxLength: number;
  /** Salva; erro = a frase aparece e o popover fica. */
  readonly onSave: (name: string) => Promise<unknown>;
}

function NameForm({ label, initial, saveLabel, maxLength, onSave, onDone }: Omit<NamePopoverProps, keyof TriggerProps> & { readonly onDone: () => void }) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(event: FormEvent): Promise<void> {
    event.preventDefault();
    const next = value.trim();
    if (next === '') return setError('Give it a name.');
    if (next === initial) return onDone();
    setBusy(true);
    try {
      await onSave(next);
      onDone();
    } catch (caught) {
      setError(messageOf(caught));
      setBusy(false);
    }
  }

  return (
    <form className="flex flex-col gap-[8px]" noValidate onSubmit={(event) => void save(event)}>
      <input
        aria-label={label}
        autoFocus
        className={`${FIELD} h-[36px] fs-12`}
        maxLength={maxLength}
        onChange={(event) => setValue(event.currentTarget.value)}
        onFocus={(event) => event.currentTarget.select()}
        spellCheck={false}
        value={value}
      />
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
          {busy ? 'Saving…' : saveLabel}
        </button>
      </span>
    </form>
  );
}

/** Dar nome, num popover colado no lápis. */
export function NamePopover({ trigger, triggerClassName, triggerLabel, placement = 'bottom end', ...form }: NamePopoverProps) {
  const [open, setOpen] = useState(false);
  return (
    <Popover isOpen={open} onOpenChange={setOpen}>
      <Popover.Trigger aria-label={triggerLabel} className={triggerClassName} title={triggerLabel}>
        {trigger}
      </Popover.Trigger>
      <Popover.Content className={`${MENU_POPOVER} w-[260px] p-[10px]`} offset={6} placement={placement}>
        <Popover.Dialog aria-label={triggerLabel} className="outline-none">
          {open ? <NameForm {...form} onDone={() => setOpen(false)} /> : null}
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
  );
}

export interface ConfirmPopoverProps extends TriggerProps {
  /** A pergunta, em uma frase ("Delete R2?"). */
  readonly title: string;
  /** O que acontece, sem susto ("What is inside moves to All files."). */
  readonly body?: string;
  readonly confirmLabel: string;
  readonly onConfirm: () => Promise<unknown>;
}

/** Confirmar o que apaga, num popover colado no botão — no lugar da janela de "Are you sure?". */
export function ConfirmPopover({ trigger, triggerClassName, triggerLabel, placement = 'bottom end', title, body, confirmLabel, onConfirm }: ConfirmPopoverProps) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <Popover isOpen={open} onOpenChange={setOpen}>
      <Popover.Trigger aria-label={triggerLabel} className={triggerClassName} title={triggerLabel}>
        {trigger}
      </Popover.Trigger>
      <Popover.Content className={`${MENU_POPOVER} w-[260px] p-[12px]`} offset={6} placement={placement}>
        <Popover.Dialog aria-label={title} className="flex flex-col gap-[6px] outline-none">
          <span className="fs-12.5 font-semibold">{title}</span>
          {body === undefined ? null : <span className="fs-11 leading-[1.45] text-fg-tertiary">{body}</span>}
          <span className="mt-[4px] flex justify-end gap-[6px]">
            <button className={pill('quiet', 'sm')} onClick={() => setOpen(false)} type="button">
              Cancel
            </button>
            <button
              className={`${pill('danger', 'sm')} bg-destructive-soft font-semibold`}
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void onConfirm().finally(() => {
                  setBusy(false);
                  setOpen(false);
                });
              }}
              type="button"
            >
              {busy ? 'Working…' : confirmLabel}
            </button>
          </span>
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
  );
}
