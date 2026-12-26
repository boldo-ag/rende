/**
 * `/jobs/upscale` — o job avulso de upscale (marco 10): soltar um `.zip` de imagens, escolher 2× ou 4×
 * (com o Remacri) e mandar. O zip sobe direto para o R2, e o job nasce já na fila, sem análise. Sem o
 * bucket configurado, a tela só diz isso. Com o upscale desligado na farm (`RENDE_UPSCALE`), 404.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { NewUpscale } from '@/components/jobs/new-upscale';
import { Empty, Icon } from '@/components/ui';
import { OVERLINE, PAGE_TITLE } from '@/components/ui/classes';
import { farmOf } from '@/lib/farm';
import { getNewUpscaleScreen } from '@/lib/jobs/draft';
import { requestCtx } from '@/lib/server/api';

export const metadata: Metadata = { title: 'New upscale job' };

export default async function NewUpscalePage() {
  if (!farmOf().upscale) notFound();
  const screen = await getNewUpscaleScreen(await requestCtx());
  return (
    <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-[20px] px-[16px] pb-[48px] pt-[16px] sm:px-[28px]">
      <Link className="flex w-fit items-center gap-[6px] fs-11.5 text-fg-tertiary no-underline hover:text-fg" href="/jobs">
        <Icon name="back" size={13} />
        Jobs
      </Link>
      <header className="flex flex-col gap-[8px]">
        <span className={OVERLINE}>Upscale images with Remacri</span>
        <h1 className={PAGE_TITLE}>New upscale job</h1>
      </header>
      {screen.uploads ? (
        <NewUpscale billingChoice={screen.billingChoice} priorityCeiling={screen.priorityCeiling} />
      ) : (
        <section className="rounded-surface bg-card">
          <Empty description="Images go straight from the browser to the farm storage (R2), and this server is not connected to it yet. An admin has to set the S3_* variables." icon="upload" title="Uploads are not configured" />
        </section>
      )}
    </div>
  );
}
