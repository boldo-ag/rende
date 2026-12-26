'use client';

/**
 * Os botões de um alerta (marco 12): a sugestão (subir a prioridade, ligar a nuvem — esta pede confirmação, com
 * o preço; um link só leva), "Snooze 2 h", "Dismiss" e o "Mark all as seen" da lista. Depois de cada um, a tela
 * se atualiza; o erro do servidor vira toast.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { Icon, useToast } from '@/components/ui';
import { ConfirmPopover } from '@/components/ui/inline-popover';
import { pill, type PillSize } from '@/components/ui/pill';
import { alertAction, markAllAlertsSeen, messageOf } from '@/lib/client/api';

function useRun() {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<unknown>, done?: string): Promise<void> => {
    setBusy(true);
    try {
      await work();
      if (done !== undefined) toast.show({ message: done, tone: 'success' });
      router.refresh();
    } catch (caught) {
      toast.show({ message: messageOf(caught), tone: 'error' });
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}

export interface SuggestionButtonProps {
  readonly alertId: string;
  readonly suggestion: { readonly id: string; readonly button: string; readonly href: string | null; readonly strong: boolean };
  /** A confirmação da nuvem: o título e o preço. `null`: sem confirmação. */
  readonly confirm?: { readonly title: string; readonly body: string } | null;
  readonly size?: PillSize;
}

export function SuggestionButton({ alertId, suggestion, confirm = null, size = 'xs' }: SuggestionButtonProps) {
  const { busy, run } = useRun();
  const className = pill(suggestion.strong ? 'outlineBrand' : 'paper', size);
  if (suggestion.href !== null) {
    return (
      <Link className={className} href={suggestion.href as Route} prefetch={false}>
        {suggestion.button}
      </Link>
    );
  }
  const apply = (): Promise<void> => run(() => alertAction(alertId, 'apply', suggestion.id), 'Done.');
  if (confirm !== null) {
    return <ConfirmPopover body={confirm.body} confirmLabel={suggestion.button.replace('…', '')} onConfirm={apply} title={confirm.title} trigger={suggestion.button} triggerClassName={className} triggerLabel={suggestion.button} />;
  }
  return (
    <button className={className} disabled={busy} onClick={() => void apply()} type="button">
      {suggestion.button}
    </button>
  );
}

export function AlertStateButtons({ alertId, open }: { readonly alertId: string; readonly open: boolean }) {
  const { busy, run } = useRun();
  if (!open) return null;
  return (
    <span className="flex flex-wrap gap-[8px]">
      <button className={pill('paper')} disabled={busy} onClick={() => void run(() => alertAction(alertId, 'snooze'), 'Snoozed for 2 h.')} type="button">
        Snooze 2 h
      </button>
      <button className={pill('paperMuted')} disabled={busy} onClick={() => void run(() => alertAction(alertId, 'dismiss'))} type="button">
        Dismiss
      </button>
    </span>
  );
}

export function DismissIcon({ alertId }: { readonly alertId: string }) {
  const { busy, run } = useRun();
  return (
    <button aria-label="Dismiss" className="flex size-[26px] cursor-pointer items-center justify-center rounded-full text-fg-tertiary hover:bg-ink-hover disabled:opacity-40" disabled={busy} onClick={() => void run(() => alertAction(alertId, 'dismiss'))} title="Dismiss" type="button">
      <Icon name="close" size={14} />
    </button>
  );
}

export function MarkAllSeen({ disabled }: { readonly disabled: boolean }) {
  const { busy, run } = useRun();
  return (
    <button className={pill('paper')} disabled={disabled || busy} onClick={() => void run(() => markAllAlertsSeen())} type="button">
      Mark all as seen
    </button>
  );
}
