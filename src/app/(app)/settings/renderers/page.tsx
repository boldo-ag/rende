/**
 * `/settings/renderers` — os renderizadores da farm (22/12/2026, etapa 7 de notas internas), só do
 * admin: cada receita com quem pode usar, a versão, as máquinas e os jobs. "Import" abre o editor vazio. Tudo vem
 * pronto de `src/lib/recipes/settings.ts`.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { Chip, Icon, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, TableScroll } from '@/components/ui';
import { OVERLINE, PAGE_TITLE } from '@/components/ui/classes';
import { pill } from '@/components/ui/pill';
import { ACCESS_LABEL, ACCESS_TONE } from '@/lib/recipes/labels';
import { rendererRows } from '@/lib/recipes/settings';
import { requestCtx } from '@/lib/server/api';

export const metadata: Metadata = { title: 'Renderers' };

export default async function RenderersPage() {
  const rows = await rendererRows(await requestCtx());
  if (rows === null) notFound();
  return (
    <div className="mx-auto flex w-full max-w-[1100px] flex-col gap-[20px] px-[16px] pb-[48px] pt-[16px] sm:px-[28px]">
      <header className="flex flex-wrap items-end gap-[16px]">
        <div className="flex min-w-0 flex-1 flex-col gap-[8px]">
          <span className={OVERLINE}>Settings</span>
          <h1 className={PAGE_TITLE}>Renderers</h1>
          <p className="m-0 max-w-[640px] fs-12.5 leading-[1.5] text-fg-secondary">
            Each renderer is a small text file, the recipe: how to find the program, how to render a frame, how to read its log. To create one, ask Claude with{' '}
            <Link className="text-brand-text" href="/connections">
              Rende in Claude
            </Link>
            .
          </p>
        </div>
        <Link className={pill('filled')} href="/settings/renderers/new">
          <Icon name="upload" size={13} />
          Import
        </Link>
      </header>
      <section className="rounded-surface bg-card p-[8px]">
        <TableScroll>
          <Table>
            <TableHead>
              <TableRow>
                <TableHeaderCell>Renderer</TableHeaderCell>
                <TableHeaderCell>Who can use it</TableHeaderCell>
                <TableHeaderCell>Version</TableHeaderCell>
                <TableHeaderCell>Machines that render with it</TableHeaderCell>
                <TableHeaderCell>Jobs now</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id}>
                  <TableCell>
                    <Link className="flex flex-col gap-[2px] no-underline" href={`/settings/renderers/${row.id}`}>
                      <span className="fs-12.5 font-semibold text-fg">{row.name}</span>
                      <span className="font-mono fs-10.5 text-fg-tertiary">{row.id}</span>
                    </Link>
                  </TableCell>
                  <TableCell>
                    <Chip dot tone={ACCESS_TONE[row.access]}>
                      {ACCESS_LABEL[row.access]}
                    </Chip>
                  </TableCell>
                  <TableCell>{row.version}</TableCell>
                  <TableCell>{row.machines}</TableCell>
                  <TableCell>{row.jobs}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableScroll>
      </section>
    </div>
  );
}
