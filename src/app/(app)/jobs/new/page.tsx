/**
 * `/jobs/new` — mandar uma cena pelo painel (marco 4): soltar o `.zip` ou o `.c4d`, ver o thumb na
 * hora, o upload direto para o R2, o probe preencher o formulário, e "Render". Com `?draft=12`, o
 * rascunho que já subiu (a tela troca a URL para isso assim que o upload termina). Sem o bucket
 * configurado, a tela só diz isso. Tudo vem pronto de `getNewJobScreen` (`src/lib/jobs/draft.ts`).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { NewJob } from '@/components/jobs/new-job';
import { Empty, Icon } from '@/components/ui';
import { OVERLINE, PAGE_TITLE } from '@/components/ui/classes';
import { getNewJobScreen } from '@/lib/jobs/draft';
import { requestCtx } from '@/lib/server/api';

export const metadata: Metadata = { title: 'New job' };

type Props = { readonly searchParams: Promise<{ draft?: string | string[] }> };

export default async function NewJobPage({ searchParams }: Props) {
  const screen = await getNewJobScreen(await requestCtx(), await searchParams);
  if (screen.notFound) notFound();
  return (
    <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-[20px] px-[16px] pb-[48px] pt-[16px] sm:px-[28px]">
      <Link className="flex w-fit items-center gap-[6px] fs-11.5 text-fg-tertiary no-underline hover:text-fg" href="/jobs">
        <Icon name="back" size={13} />
        Jobs
      </Link>
      <header className="flex flex-col gap-[8px]">
        <span className={OVERLINE}>{screen.draft === null ? 'Send a scene to the farm' : `Job #${screen.draft.number} · draft`}</span>
        <h1 className={PAGE_TITLE}>New job</h1>
      </header>
      {screen.uploads ? (
        <NewJob draft={screen.draft} priorityCeiling={screen.priorityCeiling} sceneExtensions={screen.sceneExtensions} />
      ) : (
        <section className="rounded-surface bg-card">
          <Empty description="Scenes go straight from the browser to the farm storage (R2), and this server is not connected to it yet. An admin has to set the S3_* variables." icon="upload" title="Uploads are not configured" />
        </section>
      )}
    </div>
  );
}
