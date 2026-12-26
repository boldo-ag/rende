/**
 * `/jobs/[number]` — um job: o cabeçalho (o thumb da cena, nome, status, dono, prioridade, frames,
 * frames por tarefa; no job urgente, quantas máquinas estão abrindo espaço para ele), as ações
 * para o dono e o admin, a entrega no Drive (o estado e o "Open in Drive", 0.9.0), os cards dos
 * frames que saíram (com o tempo de cada um, o visor e o download), a grade das tarefas (uma peça por
 * tarefa, numa caixa de até 800 px), o resumo do probe e os últimos eventos — o desenho da 0.12.1, de
 * volta em 16/10/2026 (a opção D do mockup do time). Atualiza sozinha a cada 5 s enquanto o job anda. O
 * rascunho leva ao formulário de envio (`/jobs/new?draft=12`). Tudo vem pronto de `getJobDetail`
 * (`src/lib/jobs/read.ts`).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';

import { farmOf } from '@/lib/farm';
import { DeliveryCard } from '@/components/jobs/delivery-card';
import { JobActions } from '@/components/jobs/job-actions';
import { JobProject } from '@/components/jobs/job-project';
import { RenderAgain } from '@/components/jobs/render-again';
import { JobEvents } from '@/components/jobs/job-events';
import { FrameCards } from '@/components/jobs/frame-cards';
import { JobsFrame, SidebarOpener } from '@/components/jobs/jobs-frame';
import { ProbeSummary } from '@/components/jobs/probe-summary';
import { SceneThumb } from '@/components/jobs/scene-thumb';
import { TaskGrid } from '@/components/jobs/task-grid';
import { RefreshWhile } from '@/components/refresh-while';
import { Chip, Icon, Progress } from '@/components/ui';
import { HINT_LOOSE, OVERLINE, PAGE_TITLE, SECTION_TITLE_LG } from '@/components/ui/classes';
import { pill, PillLink } from '@/components/ui/pill';
import { getJobDetail, getJobsSidebar } from '@/lib/jobs/read';
import { SIDEBAR_COOKIE, sidebarOpen } from '@/lib/jobs/sidebar-view';
import { requestCtx } from '@/lib/server/api';

type Props = { readonly params: Promise<{ number: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: `Job #${(await params).number}` };
}

function Fact({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-[3px]">
      <dt className={OVERLINE}>{label}</dt>
      <dd className="m-0 truncate fs-12.5 tabular-nums text-fg">{children}</dd>
    </div>
  );
}

export default async function JobPage({ params }: Props) {
  const ctx = await requestCtx();
  const [job, sidebar] = await Promise.all([getJobDetail(ctx, { number: (await params).number }), getJobsSidebar(ctx)]);
  if (job === null) notFound();
  return (
    // A barra dos jobs (16/10/2026, a opção E): o cartão à esquerda acaba junto com Scene e Activity.
    <JobsFrame current={job.number} groups={sidebar} initialOpen={sidebarOpen((await cookies()).get(SIDEBAR_COOKIE)?.value)}>
      <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-[20px] px-[4px] pt-[16px] md:px-[16px]">
        <RefreshWhile active={job.active} />
        <div className="flex items-center gap-[12px]">
          <SidebarOpener />
          <Link className="flex w-fit items-center gap-[6px] fs-11.5 text-fg-tertiary no-underline hover:text-fg" href="/jobs">
            <Icon name="back" size={13} />
            Jobs
          </Link>
        </div>
        <header className="flex flex-wrap items-start gap-x-[20px] gap-y-[14px]">
          <SceneThumb className="aspect-video w-[148px] shrink-0 rounded-r10" url={job.thumbUrl} />
          <div className="flex min-w-0 flex-col gap-[8px]">
            <span className={OVERLINE}>Job #{job.number}</span>
            <span className="flex flex-wrap items-center gap-[12px]">
              <h1 className={PAGE_TITLE}>{job.name}</h1>
              <Chip dot size="md" tone={job.tone}>
                {job.statusLabel}
              </Chip>
              {job.personal ? (
                <Chip size="md" tone="neutral">
                  Personal
                </Chip>
              ) : null}
              {job.makingRoom === null ? null : (
                <Chip size="md" tone="caution">
                  {job.makingRoom}
                </Chip>
              )}
            </span>
          </div>
          {job.actions.canManage || job.actions.again !== null ? (
            <div className="ml-auto flex flex-wrap items-center gap-[10px]">
              {job.actions.canManage && job.draft ? (
                <PillLink href={{ pathname: '/jobs/new', query: { draft: job.number } }} tone={job.actions.submit ? 'paper' : 'filled'}>
                  {job.actions.submit ? 'Change settings' : 'Open the form'}
                </PillLink>
              ) : null}
              {job.actions.downloadScene ? (
                <a className={pill('paper')} download href={`/api/jobs/${job.number}/scene`}>
                  <Icon name="download" size={13} />
                  {job.kind === 'UPSCALE' ? 'Download images' : 'Download scene'}
                </a>
              ) : null}
              {job.actions.again === null ? null : <RenderAgain defaults={job.actions.again} number={job.number} />}
              {job.actions.canManage ? <JobActions actions={job.actions} number={job.number} priority={job.priority} /> : null}
            </div>
          ) : null}
        </header>
        <section className="flex flex-col gap-[16px] rounded-surface bg-card px-[20px] py-[18px]">
          <dl className="m-0 grid grid-cols-2 gap-x-[24px] gap-y-[14px] sm:grid-cols-4">
            <Fact label="Owner">{job.owner}</Fact>
            <Fact label="Priority">{job.priority}</Fact>
            {job.kind === 'UPSCALE' ? (
              // Marco 10: o job avulso de upscale é um zip de imagens, sem cena.
              <Fact label="Images">{job.frames}</Fact>
            ) : (
              <>
                <Fact label="Frames">{job.frames}</Fact>
                <Fact label="Frame count">{job.frameCount === 0 ? '—' : job.frameCount}</Fact>
              </>
            )}
            {farmOf().upscale || job.upscale !== null ? <Fact label="Upscale">{job.upscale ?? 'Off'}</Fact> : null}
            {/* O renderizador (21/12/2026), quando não é o Redshift de sempre. */}
            {job.renderer.id === 'c4d-redshift' ? null : <Fact label="Renderer">{job.renderer.name}</Fact>}
            <Fact label="Submitted">{job.submitted}</Fact>
            {job.renderTime === null ? null : <Fact label={job.renderTime.label}>{job.renderTime.value}</Fact>}
            <Fact label="Deadline">{job.deadline ?? '—'}</Fact>
            {job.kind === 'UPSCALE' || (job.planner.choices === null && job.planner.code === null) ? null : (
              <Fact label="Planner project">
                <JobProject planner={job.planner} number={job.number} />
              </Fact>
            )}
            {job.kind === 'UPSCALE' ? null : <Fact label="Scene">{job.take === null ? job.sceneFile : `${job.sceneFile} · ${job.take}`}</Fact>}
          </dl>
          <span className="flex items-center gap-[12px]">
            <Progress className="flex-1" label={job.progressLabel} tone={job.tone} value={job.progress} />
            <span className="whitespace-nowrap fs-11.5 tabular-nums text-fg-secondary">{job.progressLabel}</span>
          </span>
        </section>
        {/* Sem o Drive (etapa 8a), o job pronto se baixa logo abaixo, em "Download rendered frames". */}
        {job.delivery === null && !farmOf().drive ? null : <DeliveryCard deliver={job.actions.deliver} delivery={job.delivery} number={job.number} />}
        {/* A opção D (16/10/2026): os frames entre o Drive e as tarefas, e a grade das tarefas em até 800 px. */}
        <FrameCards cards={job.cards} download={job.download} images={job.images} number={job.number} title={SECTION_TITLE_LG} total={job.imageCount} />
        <TaskGrid summary={job.tasksSummary} tiles={job.tiles} title={SECTION_TITLE_LG} />
        <div className={`grid gap-[20px] ${job.kind === 'UPSCALE' ? '' : 'lg:grid-cols-2'}`}>
          {job.kind === 'UPSCALE' ? null : (
            <section className="flex flex-col gap-[14px] rounded-surface bg-card px-[20px] py-[18px]">
              <h2 className={SECTION_TITLE_LG}>Scene</h2>
              {job.probe === null ? <p className={`m-0 ${HINT_LOOSE}`}>The scene analysis has not finished yet. It is the first task in the queue.</p> : <ProbeSummary probe={job.probe} />}
            </section>
          )}
          <section className="flex flex-col gap-[6px] rounded-surface bg-card px-[20px] py-[18px]">
            <h2 className={SECTION_TITLE_LG}>Activity</h2>
            <JobEvents events={job.events} />
          </section>
        </div>
      </div>
    </JobsFrame>
  );
}
