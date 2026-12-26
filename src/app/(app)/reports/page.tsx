/**
 * `/reports` — duas abas:
 *   - "Machine hours" (marco 7): quanto cada máquina renderizou no mês e quanto a empresa paga aos locadores,
 *     com a auditoria e o "Export CSV". O admin vê todas; quem aluga, só as dele.
 *   - "Cloud costs" (10/11/2026, `?tab=cloud`, só o admin): quanto a nuvem custou, quanto virou render, qual
 *     máquina compensa e nuvem ou torre (`src/lib/reports/cloud.ts`).
 * As tabelas: `src/components/reports/`.
 */

import type { Metadata } from 'next';
import Link from 'next/link';

import { CloudReportView } from '@/components/reports/cloud-report';
import { MachineReportTables } from '@/components/reports/machine-report';
import { Empty, Icon } from '@/components/ui';
import { PAGE_TITLE } from '@/components/ui/classes';
import { pill } from '@/components/ui/pill';
import { can } from '@/lib/auth/permissions';
import { requireUser } from '@/lib/ctx';
import { cloudReport, CloudProviderFilter } from '@/lib/reports/cloud';
import { machineReport } from '@/lib/reports/machines';
import { requestCtx } from '@/lib/server/api';

export const metadata: Metadata = { title: 'Reports' };

type Query = Record<string, string>;

function one(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function MonthNav({ label, previous, next, query }: { readonly label: string; readonly previous: string; readonly next: string | null; readonly query: Query }) {
  return (
    <nav aria-label="Month" className="flex items-center gap-[6px]">
      <Link aria-label="Previous month" className={pill('paper', 'sm')} href={{ pathname: '/reports', query: { ...query, month: previous } }}>
        <Icon name="previous" size={13} />
      </Link>
      <span className="min-w-[120px] text-center fs-13 font-semibold">{label}</span>
      {next === null ? (
        <span aria-hidden className={pill('paperOff', 'sm')}>
          <Icon name="next" size={13} />
        </span>
      ) : (
        <Link aria-label="Next month" className={pill('paper', 'sm')} href={{ pathname: '/reports', query: { ...query, month: next } }}>
          <Icon name="next" size={13} />
        </Link>
      )}
    </nav>
  );
}

/** As abas, como links (cada uma é uma página com endereço). */
function Tabs({ tab, month }: { readonly tab: 'machines' | 'cloud'; readonly month: string }) {
  const item = (active: boolean) => `flex h-[30px] items-center rounded-full px-[14px] fs-12 no-underline transition-colors duration-150 ${active ? 'bg-raised font-semibold text-fg' : 'text-fg-tertiary hover:text-fg'}`;
  return (
    <nav aria-label="Reports" className="flex gap-[2px] rounded-full bg-card p-[3px]">
      <Link aria-current={tab === 'machines' ? 'page' : undefined} className={item(tab === 'machines')} href={{ pathname: '/reports', query: { month } }}>
        Machine hours
      </Link>
      <Link aria-current={tab === 'cloud' ? 'page' : undefined} className={item(tab === 'cloud')} href={{ pathname: '/reports', query: { tab: 'cloud', month } }}>
        Cloud costs
      </Link>
    </nav>
  );
}

const PROVIDERS: readonly { readonly value: CloudProviderFilter; readonly label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'massed', label: 'Massed' },
  { value: 'shadeform', label: 'Shadeform' },
];

function ProviderFilter({ provider, month }: { readonly provider: CloudProviderFilter; readonly month: string }) {
  return (
    <nav aria-label="Provider" className="flex gap-[2px] rounded-full bg-card p-[3px]">
      {PROVIDERS.map((option) => (
        <Link
          aria-current={option.value === provider ? 'page' : undefined}
          className={`flex h-[28px] items-center rounded-full px-[12px] fs-11 no-underline transition-colors duration-150 ${option.value === provider ? 'bg-raised font-semibold text-fg' : 'text-fg-tertiary hover:text-fg'}`}
          href={{ pathname: '/reports', query: { tab: 'cloud', month, ...(option.value === 'all' ? {} : { provider: option.value }) } }}
          key={option.value}
        >
          {option.label}
        </Link>
      ))}
    </nav>
  );
}

export default async function ReportsPage({ searchParams }: { readonly searchParams: Promise<{ month?: string | string[]; tab?: string | string[]; provider?: string | string[] }> }) {
  const params = await searchParams;
  const ctx = await requestCtx();
  const admin = can(requireUser(ctx).role, 'machine:manage');
  const month = one(params.month);

  if (admin && one(params.tab) === 'cloud') {
    const provider = CloudProviderFilter.safeParse(one(params.provider));
    const report = await cloudReport(ctx, { month, provider: provider.success ? provider.data : undefined });
    const query: Query = { tab: 'cloud', ...(report.provider === 'all' ? {} : { provider: report.provider }) };
    return (
      <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-[20px] px-[16px] pb-[48px] pt-[16px] sm:px-[28px]">
        <div className="flex flex-wrap items-end gap-x-[20px] gap-y-[12px]">
          <h1 className={PAGE_TITLE}>Reports</h1>
          <Tabs month={report.month.key} tab="cloud" />
          <MonthNav label={report.label} next={report.next} previous={report.previous} query={query} />
          <div className="ml-auto flex flex-wrap items-center gap-[8px]">
            <ProviderFilter month={report.month.key} provider={report.provider} />
            <a className={pill('paper')} download href={`/api/reports/cloud?month=${report.month.key}&provider=${report.provider}`}>
              <Icon name="download" size={13} />
              Export CSV
            </a>
          </div>
        </div>
        <CloudReportView report={report} />
      </div>
    );
  }

  const report = await machineReport(ctx, { month });
  return (
    <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-[20px] px-[16px] pb-[48px] pt-[16px] sm:px-[28px]">
      <div className="flex flex-wrap items-end gap-x-[20px] gap-y-[12px]">
        <h1 className={PAGE_TITLE}>Reports</h1>
        {admin ? <Tabs month={report.month.key} tab="machines" /> : null}
        <MonthNav label={report.label} next={report.next} previous={report.previous} query={{}} />
        <a className={`${pill('paper')} ml-auto`} download href={`/api/reports/machines?month=${report.month.key}`}>
          <Icon name="download" size={13} />
          Export CSV
        </a>
      </div>
      {report.machines.length === 0 ? (
        <section className="rounded-surface bg-card">
          <Empty description="The machines show up here after they render something." icon="machines" title="No machines to report" />
        </section>
      ) : (
        <MachineReportTables report={report} />
      )}
    </div>
  );
}
