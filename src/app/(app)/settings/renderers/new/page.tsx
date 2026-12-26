/**
 * `/settings/renderers/new` — "Import" (22/12/2026, etapa 7): o editor vazio, para abrir um arquivo ou colar o texto de
 * uma receita. Um id que já existe vira uma versão nova dela; um id novo nasce desligado. Só admin.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { RendererEditor } from '@/components/renderers/renderer-editor';
import { Icon } from '@/components/ui';
import { PAGE_TITLE, SECTION_TITLE } from '@/components/ui/classes';
import { canManageRecipes, testMachines } from '@/lib/recipes/settings';
import { requestCtx } from '@/lib/server/api';

export const metadata: Metadata = { title: 'Import a renderer' };

export default async function ImportRendererPage() {
  const ctx = await requestCtx();
  if (!canManageRecipes(ctx)) notFound();
  return (
    <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-[20px] px-[16px] pb-[48px] pt-[16px] sm:px-[28px]">
      <Link className="flex w-fit items-center gap-[6px] fs-11.5 text-fg-tertiary no-underline hover:text-fg" href="/settings/renderers">
        <Icon name="back" size={13} />
        Renderers
      </Link>
      <h1 className={PAGE_TITLE}>Import a renderer</h1>
      <p className="m-0 rounded-r12 bg-caution-soft px-[14px] py-[10px] fs-12 leading-[1.5] text-caution">A recipe runs commands on your machines. Import only files from people you trust, and read “What it runs on the machines” before you test or turn it on.</p>
      <RendererEditor heading={<h2 className={SECTION_TITLE}>Recipe</h2>} initial="" machines={await testMachines(ctx)} tests={[]} />
    </div>
  );
}
