/**
 * O CARTÃO DA ENTRADA — o da porta de outro app nosso (420px no meio da tela): a marca, o título, uma linha
 * de explicação e o que a tela pedir embaixo (o botão da Conta, o caminho de volta). Usado pelas
 * telas de entrada: `/signin`, `/setup`, `/link`…
 */

import type { ReactNode } from 'react';

import { SourceNotice } from '@/components/source-notice';
import { AppMark } from '@/components/ui/app-mark';

export function EntryCard({ title, message, footer, children }: { readonly title: string; readonly message: string; readonly footer: string; readonly children?: ReactNode }) {
  return (
    <main className="flex min-h-dvh items-center justify-center overflow-y-auto px-[20px] py-[32px]">
      <div className="flex w-full max-w-[420px] flex-col gap-[12px]">
        <section className="flex flex-col gap-[16px] rounded-surface bg-card px-[22px] pb-[22px] pt-[20px]">
          <div className="flex flex-col gap-[10px]">
            <AppMark size={22} />
            <h1 className="m-0 font-display fs-25.5 font-semibold leading-[1.15] tracking-[-0.015em]">{title}</h1>
          </div>
          <p className="m-0 fs-12 leading-[1.5] text-fg-secondary">{message}</p>
          {children}
        </section>
        <p className="m-0 text-center fs-10.5 text-fg-muted">{footer}</p>
        <SourceNotice />
      </div>
    </main>
  );
}
