/**
 * `/welcome` — os primeiros passos de uma farm nova (etapa 8b): os renderizadores, a máquina, as pessoas e o primeiro job.
 * Abre depois do Setup e, desde 25/12/2026, fica no menu do avatar e no topo de `/jobs` até tudo estar feito.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { FirstStepsList } from '@/components/first-steps/first-steps-list';
import { PAGE_TITLE } from '@/components/ui/classes';
import { firstSteps } from '@/lib/people/first-steps';
import { requestCtx } from '@/lib/server/api';

export const metadata: Metadata = { title: 'Getting started' };

export default async function WelcomePage() {
  const view = await firstSteps(await requestCtx());
  if (view === null) notFound();
  return (
    <div className="mx-auto flex w-full max-w-[720px] flex-col gap-[20px] px-[16px] pb-[48px] pt-[16px] sm:px-[28px]">
      <header className="flex flex-col gap-[6px]">
        <h1 className={PAGE_TITLE}>Getting started</h1>
        <p className="m-0 fs-12.5 leading-[1.5] text-fg-secondary">
          {view.next === null ? 'All done. Your farm is ready.' : `${view.done} of ${view.steps.length} done. Open a step, do it, and come back here. You can do them in any order.`}
        </p>
      </header>
      <FirstStepsList view={view} />
    </div>
  );
}
