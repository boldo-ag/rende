/**
 * O CUSTO DA NUVEM (10/11/2026), a aba "Cloud costs" de `/reports`: o que está ligado agora, os números do mês, o gasto por
 * dia (área), qual máquina compensa, nuvem ou torre, e cada VM. Os números chegam prontos de
 * `src/lib/reports/cloud.ts`.
 */

import Link from 'next/link';

import { Chip, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, TableScroll } from '@/components/ui';
import { BIG_NUMBER, SECTION_TITLE } from '@/components/ui/classes';
import { farmOf } from '@/lib/farm';
import { providerLabel, type CloudReport, type CloudTypeRow } from '@/lib/reports/cloud';
import { brl, brl2, dailyChart, hours, int, LOW_USE, one, pct, usd, VERDICT } from '@/lib/reports/cloud-view';

import { TowerPayback } from './tower-payback';

function Section({ title, note, children }: { readonly title: string; readonly note?: string; readonly children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-[12px]">
      <div className="flex flex-wrap items-baseline justify-between gap-[10px]">
        <h2 className={SECTION_TITLE}>{title}</h2>
        {note === undefined ? null : <span className="fs-11 text-fg-tertiary">{note}</span>}
      </div>
      {children}
    </section>
  );
}

function Tile({ label, value, note, tone }: { readonly label: string; readonly value: string; readonly note: string; readonly tone?: 'caution' }) {
  return (
    <div className="flex flex-col gap-[6px] rounded-surface bg-card p-[18px]">
      <span className="fs-11 text-fg-tertiary">{label}</span>
      <span className={`${BIG_NUMBER} fs-28`}>{value}</span>
      <span className={`fs-11 ${tone === 'caution' ? 'font-semibold text-caution' : 'text-fg-tertiary'}`}>{note}</span>
    </div>
  );
}

/** O gasto por dia, em área. As medidas são as do `viewBox` (`dailyChart`); o SVG estica na largura. */
function DailyChart({ daily }: { readonly daily: CloudReport['daily'] }) {
  const chart = dailyChart(daily);
  return (
    <div className="overflow-x-auto">
      <svg aria-label={chart.summary} className="block h-auto w-full min-w-[640px]" role="img" viewBox="0 0 1200 250">
        {chart.ticks.map((tick) => (
          <g key={tick.value}>
            <line className="stroke-sunken" strokeWidth={1} x1={chart.left} x2={chart.right} y1={tick.y} y2={tick.y} />
            <text className="fill-fg-tertiary" fontSize={12} textAnchor="end" x={chart.left - 8} y={tick.y + 4}>
              {tick.value}
            </text>
          </g>
        ))}
        <path className="fill-brand opacity-[.14]" d={chart.area} />
        <polyline className="fill-none stroke-brand" points={chart.line} strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} />
        {chart.points.map((point) =>
          point.value === '' ? null : (
            <g key={point.day}>
              <circle className="fill-card stroke-brand" cx={point.x} cy={point.y} r={point.peak ? 5 : 3.5} strokeWidth={2} />
              <text className={point.peak ? 'fill-fg font-semibold' : 'fill-fg-tertiary'} fontSize={point.peak ? 13 : 11} textAnchor="middle" x={point.x} y={point.y - 10}>
                {point.value}
              </text>
            </g>
          ),
        )}
        {chart.points.map((point) =>
          point.showDay ? (
            <text className="fill-fg-tertiary" fontSize={11} key={point.day} textAnchor="middle" x={point.x} y={236}>
              {point.label}
            </text>
          ) : null,
        )}
      </svg>
    </div>
  );
}

function TypeRow({ row }: { readonly row: CloudTypeRow }) {
  const verdict = VERDICT[row.verdict];
  return (
    <TableRow>
      <TableCell className="whitespace-nowrap fs-12.5 font-semibold">{row.label}</TableCell>
      <TableCell className="whitespace-nowrap">{providerLabel(row.provider)}</TableCell>
      <TableCell align="end">{row.vms}</TableCell>
      <TableCell align="end" className="whitespace-nowrap">{hours(row.hours)}</TableCell>
      <TableCell align="end" className="whitespace-nowrap">{usd(row.costUsd, true)}</TableCell>
      <TableCell align="end" className={row.use < LOW_USE ? 'font-semibold text-caution' : ''}>
        {pct(row.use)}
      </TableCell>
      <TableCell align="end" className="whitespace-nowrap" muted={row.speed === null}>
        {row.speed === null ? 'not measured' : row.speed.toFixed(2)}
      </TableCell>
      <TableCell align="end" className="whitespace-nowrap font-semibold" muted={row.realCostUsd === null}>
        {row.realCostUsd === null ? '—' : `${usd(row.realCostUsd)}${row.speed === null ? ' raw' : ''}`}
      </TableCell>
      <TableCell>
        <Chip tone={verdict.tone}>{verdict.label}</Chip>
      </TableCell>
    </TableRow>
  );
}

function VmRows({ rows }: { readonly rows: CloudReport['vms'] }) {
  return rows.map((row) => (
    <TableRow key={row.id}>
      <TableCell>
        <span className="flex min-w-0 flex-col">
          <Link className="truncate fs-12.5 font-semibold text-fg no-underline hover:underline" href={`/machines/${row.name}`}>
            {row.name}
          </Link>
          <span className="truncate fs-10.5 text-fg-tertiary">
            {row.startedAt.toISOString().slice(5, 16).replace('T', ' ')} UTC{row.on ? ' · on now' : ''}
          </span>
        </span>
      </TableCell>
      <TableCell className="whitespace-nowrap">
        {row.label} · {providerLabel(row.provider)}
      </TableCell>
      <TableCell align="end" className="whitespace-nowrap">{hours(row.hours)}</TableCell>
      <TableCell align="end" className={`whitespace-nowrap ${row.setupMinutes === null ? 'font-semibold text-destructive' : ''}`}>
        {row.setupMinutes === null ? (row.on ? 'setting up' : 'never ready') : `${row.setupMinutes} min`}
      </TableCell>
      <TableCell align="end">{row.frames === 0 ? '—' : int(row.frames)}</TableCell>
      <TableCell align="end" className={row.use < LOW_USE ? 'font-semibold text-caution' : ''}>
        {pct(row.use)}
      </TableCell>
      <TableCell align="end" className="whitespace-nowrap font-semibold">
        {usd(row.costUsd)}
      </TableCell>
      <TableCell className="whitespace-nowrap">
        {row.jobs.length === 0 ? (
          <span className="text-fg-tertiary">—</span>
        ) : row.jobs.length === 1 ? (
          <Link href={`/jobs/${row.jobs[0] ?? ''}`}>#{row.jobs[0]}</Link>
        ) : (
          <span title={row.jobs.map((job) => `#${job}`).join(' ')}>{row.jobs.length} jobs</span>
        )}
      </TableCell>
    </TableRow>
  ));
}

const VM_HEAD = (
  <TableHead>
    <TableRow>
      <TableHeaderCell className="w-full">Machine</TableHeaderCell>
      <TableHeaderCell>Type</TableHeaderCell>
      <TableHeaderCell align="end" className="whitespace-nowrap">Hours on</TableHeaderCell>
      <TableHeaderCell align="end">Setup</TableHeaderCell>
      <TableHeaderCell align="end">Frames</TableHeaderCell>
      <TableHeaderCell align="end">Rendering</TableHeaderCell>
      <TableHeaderCell align="end">Cost</TableHeaderCell>
      <TableHeaderCell>Jobs</TableHeaderCell>
    </TableRow>
  </TableHead>
);

export function CloudReportView({ report }: { readonly report: CloudReport }) {
  const { totals, tower, compare } = report;
  // A comparação com a torre alugada e os reais são da locação (etapa 8a).
  const { rentals } = farmOf();
  const firstVms = report.vms.slice(0, 10);
  const moreVms = report.vms.slice(10);
  const towerCheaper = !rentals || totals.realCostUsd === null ? null : totals.realCostUsd / tower.realCostUsd;
  return (
    <div className="flex flex-col gap-[28px]">
      {report.running.map((row) => (
        <section aria-label={`Running now: ${row.name}`} className="flex flex-wrap items-center gap-x-[24px] gap-y-[8px] rounded-surface bg-card px-[18px] py-[14px] fs-12" key={row.id}>
          <span className="flex items-center gap-[8px] font-semibold">
            <span aria-hidden className="size-[8px] rounded-full bg-positive" />
            Running now
          </span>
          <span>
            {row.name} · {row.label} · {providerLabel(row.provider)}
          </span>
          <span className="text-fg-tertiary">
            {usd(row.centsPerHour / 100)}/h · on for {hours(row.hours)} · {usd(row.costUsd)} so far
          </span>
          <span className={row.use < LOW_USE ? 'font-semibold text-caution' : 'text-fg-tertiary'}>Rendering {pct(row.use)} of the time</span>
          <Link className="ml-auto font-semibold" href={`/machines/${row.name}`}>
            Open machine
          </Link>
        </section>
      ))}

      <section aria-label="This month" className="grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-[16px]">
        <Tile label={`Spent in ${report.label}`} note={`${rentals ? `about ${brl(totals.costBrl)} · ` : ''}${totals.vms} VMs · ${one(totals.hours)} h on`} value={usd(totals.costUsd, true)} />
        <Tile label="Paid while rendering" note={`${usd(totals.idleUsd, true)} paid with GPUs idle`} tone={totals.idleUsd > 0 ? 'caution' : undefined} value={pct(totals.use)} />
        <Tile
          label="Real cost per GPU-hour"
          note={!rentals ? 'What a GPU-hour of rendering really cost' : towerCheaper === null ? `Rented tower: ${usd(tower.realCostUsd)}` : `Rented tower: ${usd(tower.realCostUsd)} (${one(towerCheaper)}× less)`}
          value={totals.realCostUsd === null ? '—' : usd(totals.realCostUsd)}
        />
        <Tile label="Frames rendered in the cloud" note={totals.costPerFrameUsd === null ? 'No frames yet' : `${usd(totals.costPerFrameUsd)} per frame, on average`} value={int(totals.frames)} />
      </section>

      <Section note={totals.neverRenderedVms === 0 ? 'US$ per day' : `US$ per day · ${usd(totals.neverRenderedUsd)} on ${totals.neverRenderedVms} VMs that never rendered`} title="Spend per day">
        <div className="rounded-surface bg-card p-[16px]">
          <DailyChart daily={report.daily} />
        </div>
      </Section>

      <Section note="Real cost per GPU-hour = what you paid, divided by the hours the GPUs rendered, adjusted to RTX 6000 Ada speed." title="Which machine is worth it">
        <TableScroll card>
          <Table label="Cost by machine type">
            <TableHead>
              <TableRow>
                <TableHeaderCell className="w-full">Machine type</TableHeaderCell>
                <TableHeaderCell>Provider</TableHeaderCell>
                <TableHeaderCell align="end">VMs</TableHeaderCell>
                <TableHeaderCell align="end" className="whitespace-nowrap">Hours on</TableHeaderCell>
                <TableHeaderCell align="end">Spent</TableHeaderCell>
                <TableHeaderCell align="end">Rendering</TableHeaderCell>
                <TableHeaderCell align="end" className="whitespace-nowrap">Speed per GPU</TableHeaderCell>
                <TableHeaderCell align="end" className="whitespace-nowrap">Real cost / GPU-hour</TableHeaderCell>
                <TableHeaderCell>Verdict</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {!rentals ? null : (
              <TableRow>
                <TableCell className="whitespace-nowrap fs-12.5 font-semibold">Rented tower · {'RTX 4090'}</TableCell>
                <TableCell muted>Lessor</TableCell>
                <TableCell align="end" muted>
                  —
                </TableCell>
                <TableCell align="end" muted>
                  —
                </TableCell>
                <TableCell align="end" className="whitespace-nowrap" muted>
                  {brl2(tower.rateBrl)} / GPU-h
                </TableCell>
                <TableCell align="end" className="whitespace-nowrap" muted>
                  pays only rendering
                </TableCell>
                <TableCell align="end" muted={tower.speed === null}>
                  {tower.speed === null ? 'not measured' : tower.speed.toFixed(2)}
                </TableCell>
                <TableCell align="end" className="whitespace-nowrap font-semibold">
                  {usd(tower.realCostUsd)}
                </TableCell>
                <TableCell>
                  <Chip tone="positive">Cheapest</Chip>
                </TableCell>
              </TableRow>
              )}
              {report.types.map((row) => (
                <TypeRow key={`${row.label}-${row.provider}`} row={row} />
              ))}
            </TableBody>
          </Table>
        </TableScroll>
        <span className="fs-10.5 text-fg-tertiary">
          Speed per GPU comes from jobs that ran on two machine types at once, in the last 120 days. 1.00 = one RTX 6000 Ada.
          {!rentals || tower.fromLessor ? '' : ' Tower rate: the default rate of R$ 1,50 (no rented machine has a rate yet).'}
        </span>
      </Section>

      {!rentals ? null : (
      <Section title="Cloud or towers?">
        <div className="grid grid-cols-[repeat(auto-fit,minmax(260px,1fr))] gap-[16px]">
          <div className="flex flex-col gap-[6px] rounded-surface bg-card p-[18px]">
            <span className="fs-11 text-fg-tertiary">{report.label} in the cloud</span>
            <span className={`${BIG_NUMBER} fs-25.5`}>{brl(totals.costBrl)}</span>
            <span className="fs-12">
              = {one(compare.towers)} rented towers for the whole month ({brl(compare.towerMonthBrl)} each)
            </span>
          </div>
          <div className="flex flex-col gap-[6px] rounded-surface bg-card p-[18px]">
            <span className="fs-11 text-fg-tertiary">Same work on rented towers</span>
            <span className={`${BIG_NUMBER} fs-25.5`}>about {brl(compare.sameWorkBrl)}</span>
            <span className="fs-12">{compare.savingsBrl > 0 ? `You would save about ${brl(compare.savingsBrl)}, if the towers were free on those days.` : 'The cloud did not cost more than towers this month.'}</span>
          </div>
          <TowerPayback monthlyCloudBrl={totals.costBrl} />
        </div>
        {compare.breakEvenGpuHours === null ? null : (
          <p className="m-0 rounded-r14 bg-brand-soft px-[14px] py-[12px] fs-12 text-brand-text">
            <strong>Rule of thumb:</strong> if the farm needs more than about {int(compare.breakEvenGpuHours)} cloud GPU-hours a month for 2 months in a row, another tower for the whole month is cheaper. This month: {int(Math.round(totals.renderGpuHours))}.
          </p>
        )}
      </Section>
      )}

      <Section note={`${report.vms.length} VMs · sorted by cost`} title="Each VM">
        {report.vms.length === 0 ? (
          <div className="rounded-surface bg-card p-[18px] fs-12 text-fg-tertiary">No cloud machine was on this month.</div>
        ) : (
          <>
            <TableScroll card>
              <Table label="Each VM this month">
                {VM_HEAD}
                <TableBody>
                  <VmRows rows={firstVms} />
                </TableBody>
              </Table>
            </TableScroll>
            {moreVms.length === 0 ? null : (
              <details className="flex flex-col gap-[12px]">
                <summary className="w-fit cursor-pointer fs-12 font-semibold text-brand-text">Show all {report.vms.length} VMs</summary>
                <TableScroll card>
                  <Table label="The other VMs this month">
                    {VM_HEAD}
                    <TableBody>
                      <VmRows rows={moreVms} />
                    </TableBody>
                  </Table>
                </TableScroll>
              </details>
            )}
          </>
        )}
      </Section>

      <p className="m-0 fs-10.5 text-fg-tertiary">
        Prices are what the provider charged per hour when the VM was turned on; the bill is the provider&apos;s.{rentals ? ` R$ at ${brl2(report.brlPerUsd).replace('R$ ', '')}.` : ''} Your own towers cost only power and are not in this report.
      </p>
    </div>
  );
}
