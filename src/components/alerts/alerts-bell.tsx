'use client';

/**
 * O SININHO DO TOPO (marco 12, só para o admin): o número dos alertas novos (abertos, não vistos, sem os
 * adiados nem os INFO) e, aberto, os 4 mais importantes, "Mark as seen" e "See all alerts". Os dados chegam do
 * layout (`alertsBell`, `src/lib/alerts/read.ts`); a tela se atualiza com o resto da página.
 */

import { Popover } from '@heroui/react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { Icon } from '@/components/ui';
import { MENU_POPOVER } from '@/components/ui/menu';
import { markAllAlertsSeen } from '@/lib/client/api';
import type { Bell } from '@/lib/alerts/read';

import { TONE_DOT } from './alert-tone';

export function AlertsBell({ bell }: { readonly bell: Bell }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const label = bell.unseen === 0 ? 'Alerts' : `Alerts, ${bell.unseen} new`;
  const seeAll = async (): Promise<void> => {
    setBusy(true);
    await markAllAlertsSeen().catch(() => undefined);
    setBusy(false);
    router.refresh();
  };
  return (
    <Popover>
      <Popover.Trigger aria-label={label} className={`relative flex size-[32px] flex-none cursor-pointer items-center justify-center rounded-full ${bell.unseen > 0 ? 'bg-brand-soft text-brand-text' : 'text-fg-tertiary hover:bg-ink-hover'}`}>
        <Icon name="alerts" size={16} />
        {bell.unseen === 0 ? null : (
          <span className="absolute -right-[3px] -top-[3px] flex h-[17px] min-w-[17px] items-center justify-center rounded-full border-2 border-canvas bg-destructive-solid px-[4px] fs-9.5 font-bold tabular-nums text-on-solid">{bell.unseen}</span>
        )}
      </Popover.Trigger>
      <Popover.Content className={`${MENU_POPOVER} flex w-[380px] flex-col p-0`} offset={6} placement="bottom end">
        <span className="flex items-center gap-[8px] px-[14px] pb-[8px] pt-[12px]">
          <span className="fs-13 font-semibold text-fg">Alerts</span>
          <span className="fs-11 text-fg-tertiary">{bell.unseen === 0 ? 'nothing new' : `${bell.unseen} new`}</span>
          {bell.unseen === 0 ? null : (
            <button className="ml-auto cursor-pointer fs-11 font-semibold text-brand-text disabled:opacity-40" disabled={busy} onClick={() => void seeAll()} type="button">
              Mark as seen
            </button>
          )}
        </span>
        {bell.items.length === 0 ? <span className="border-t border-edge px-[14px] py-[14px] fs-12 text-fg-tertiary">No open alerts. The farm is fine.</span> : null}
        {bell.items.map((item) => (
          <Link className="flex gap-[10px] border-t border-edge px-[14px] py-[10px] text-fg no-underline hover:bg-ink-hover" href={`/alerts/${item.id}`} key={item.id} prefetch={false}>
            <span aria-hidden className={`mt-[5px] size-[8px] flex-none rounded-full ${TONE_DOT[item.tone]}`} />
            <span className="flex min-w-0 flex-1 flex-col gap-[2px]">
              <span className="flex items-baseline gap-[8px]">
                <span className={`min-w-0 flex-1 fs-12 ${item.unread ? 'font-semibold' : ''}`}>{item.title}</span>
                <span className="whitespace-nowrap fs-10.5 text-fg-tertiary">{item.when}</span>
              </span>
              <span className="line-clamp-2 fs-11 text-fg-tertiary">{item.sub}</span>
            </span>
          </Link>
        ))}
        <Link className="flex h-[40px] items-center justify-center gap-[6px] border-t border-edge fs-12 font-semibold text-brand-text no-underline hover:bg-ink-hover" href="/alerts" prefetch={false}>
          See all alerts
          <Icon name="forward" size={12} />
        </Link>
      </Popover.Content>
    </Popover>
  );
}
