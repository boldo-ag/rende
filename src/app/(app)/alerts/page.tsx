/**
 * `/alerts` — os alertas da farm (marco 12, só o admin): os abertos (o padrão), os que passaram ou foram
 * dispensados, ou todos. A tabela: `src/components/alerts/alerts-table.tsx`. Atualiza sozinha a cada 5 s
 * enquanto houver alerta aberto (o worker confere de 5 em 5 min).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { MarkAllSeen } from '@/components/alerts/alert-buttons';
import { AlertsTable } from '@/components/alerts/alerts-table';
import { RefreshWhile } from '@/components/refresh-while';
import { Empty } from '@/components/ui';
import { PAGE_TITLE } from '@/components/ui/classes';
import { plannerFromEnv } from '@/lib/planner/client';
import { alertsBell, alertsShowOf, listAlerts, type AlertsShow } from '@/lib/alerts/read';
import { requestCtx } from '@/lib/server/api';

export const metadata: Metadata = { title: 'Alerts' };

const SHOW: readonly { readonly value: AlertsShow; readonly label: string }[] = [
  { value: 'open', label: 'Open' },
  { value: 'resolved', label: 'Resolved' },
  { value: 'all', label: 'All' },
];

export default async function AlertsPage({ searchParams }: { readonly searchParams: Promise<{ show?: string | string[] }> }) {
  const ctx = await requestCtx();
  if ((await alertsBell(ctx)) === null) notFound();
  const { show: raw } = await searchParams;
  const show = alertsShowOf(typeof raw === 'string' ? raw : undefined);
  const list = await listAlerts(ctx, show, plannerFromEnv() !== null);
  return (
    <div className="mx-auto flex w-full max-w-[1720px] flex-col gap-[20px] px-[16px] pb-[48px] pt-[16px] sm:px-[28px]">
      <RefreshWhile active={list.open > 0} />
      <div className="flex flex-wrap items-center gap-x-[20px] gap-y-[12px]">
        <h1 className={PAGE_TITLE}>Alerts</h1>
        <nav aria-label="Show" className="flex rounded-full bg-sunken p-[3px]">
          {SHOW.map((option) => (
            <Link
              aria-current={option.value === show ? 'page' : undefined}
              className={`flex h-[28px] items-center rounded-full px-[14px] fs-12 font-semibold no-underline ${option.value === show ? 'bg-raised text-fg' : 'text-fg-tertiary hover:text-fg'}`}
              href={option.value === 'open' ? '/alerts' : `/alerts?show=${option.value}`}
              key={option.value}
            >
              {option.label}
              {option.value === 'open' && list.open > 0 ? ` · ${list.open}` : ''}
            </Link>
          ))}
        </nav>
        <span className="fs-11.5 text-fg-tertiary">{list.checked}</span>
        <span className="ml-auto">
          <MarkAllSeen disabled={list.unseen === 0} />
        </span>
      </div>
      {list.rows.length === 0 ? (
        <section className="rounded-surface bg-card">
          <Empty
            description={show === 'open' ? 'Rende checks the queue every 5 minutes and tells the admins when a delivery is at risk or something breaks.' : 'Alerts that passed or were dismissed show up here.'}
            icon="alerts"
            title={show === 'open' ? 'No open alerts' : 'Nothing here yet'}
          />
        </section>
      ) : (
        <AlertsTable quiet={show === 'open' ? list.quiet : []} plannerOn={list.plannerOn} rows={list.rows} />
      )}
    </div>
  );
}
