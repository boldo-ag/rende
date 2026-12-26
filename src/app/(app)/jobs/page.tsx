/**
 * `/jobs` — a fila da farm, na tabela (`src/components/jobs/jobs-table.tsx`, o padrão) ou em cartões
 * (`jobs-cards.tsx`, como os projetos de outro app nosso), à escolha de cada um (`jobs-view-toggle.tsx`, num
 * cookie). Atualiza sozinha a cada 5 s enquanto houver job andando.
 *
 * O "New job" leva a `/jobs/new` (o envio da cena para o R2, marco 4). O desenho é o da lista de
 * projetos de outro app nosso: coluna de até 1280px, o título em Barlow e a ação cheia à direita. A busca e o
 * "Only mine" (21/10/2026) moram no topo, em `jobs-browser.tsx`.
 *
 * Aos poucos (13/11/2026): os não terminados e os 50 últimos que terminaram; `?limit=100` é o "Load more", e
 * `?q=` a busca, que o servidor faz em todos os jobs (`listJobs`). O "Only mine" vem do cookie.
 */

import type { Metadata } from 'next';
import { cookies } from 'next/headers';

import { FirstStepsList } from '@/components/first-steps/first-steps-list';
import { HideFirstSteps } from '@/components/first-steps/hide-first-steps';
import { JobsBrowser } from '@/components/jobs/jobs-browser';
import { JobsViewToggle } from '@/components/jobs/jobs-view-toggle';
import { RefreshWhile } from '@/components/refresh-while';
import { Icon } from '@/components/ui';
import { PillLink } from '@/components/ui/pill';
import { farmOf } from '@/lib/farm';
import { listJobs } from '@/lib/jobs/read';
import { JOBS_MINE_COOKIE, JOBS_VIEW_COOKIE, jobsMineOf, jobsViewOf } from '@/lib/jobs/view';
import { firstSteps } from '@/lib/people/first-steps';
import { FIRST_STEPS_COOKIE, firstStepsHidden } from '@/lib/people/first-steps-cookie';
import { requestCtx } from '@/lib/server/api';

export const metadata: Metadata = { title: 'Jobs' };

export default async function JobsPage({ searchParams }: { readonly searchParams: Promise<{ limit?: string | string[]; q?: string | string[] }> }) {
  const params = await searchParams;
  const jar = await cookies();
  const initialMine = jobsMineOf(jar.get(JOBS_MINE_COOKIE)?.value);
  const one = (value: string | string[] | undefined): string | undefined => (typeof value === 'string' ? value : undefined);
  const ctx = await requestCtx();
  const steps = firstStepsHidden(jar.get(FIRST_STEPS_COOKIE)?.value) ? null : await firstSteps(ctx);
  const list = await listJobs(ctx, { limit: one(params.limit), q: one(params.q), mine: initialMine });
  const view = jobsViewOf(jar.get(JOBS_VIEW_COOKIE)?.value);
  return (
    // Larga como a de Machines (1720px, pedido do time em 14/10/2026): a tabela com o respiro das
    // tabelas e a coluna das ações cabe inteira numa tela larga.
    <div className="mx-auto flex w-full max-w-[1720px] flex-col gap-[20px] px-[16px] pb-[48px] pt-[16px] sm:px-[28px]">
      <RefreshWhile active={list.active} />
      {/* Uma farm nova (25/12/2026): os primeiros passos ficam aqui até estarem feitos, ou até o admin esconder. */}
      {steps === null || steps.next === null ? null : (
        <section aria-label="Getting started" className="flex flex-col gap-[14px] rounded-surface bg-card p-[20px]">
          <div className="flex items-center gap-[12px]">
            <h2 className="m-0 flex-1 fs-14 font-semibold text-fg">
              Getting started <span className="font-normal text-fg-secondary">· {steps.done} of {steps.steps.length} done</span>
            </h2>
            <HideFirstSteps />
          </div>
          <FirstStepsList className="bg-raised hover:bg-brand-soft" view={steps} />
        </section>
      )}
      <JobsBrowser
        actions={
          <>
            <JobsViewToggle view={view} />
            {/* Marco 10: o job avulso de upscale (um zip de imagens), se a farm o tem. */}
            {farmOf().upscale ? (
              <PillLink href="/jobs/upscale" tone="paper">
                <Icon name="image" size={13} />
                New upscale job
              </PillLink>
            ) : null}
            <PillLink href="/jobs/new" tone="filled">
              <Icon name="add" size={13} />
              New job
            </PillLink>
          </>
        }
        initialMine={initialMine}
        limit={list.limit}
        more={list.more}
        query={list.query}
        rows={list.rows}
        view={view}
      />
    </div>
  );
}
