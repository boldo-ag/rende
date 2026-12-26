/**
 * `/alerts/<id>` — um alerta aberto (marco 12, só o admin): `src/components/alerts/alert-detail.tsx`. Abrir conta
 * como "visto". Atualiza sozinha a cada 5 s enquanto o alerta está aberto.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { AlertDetail } from '@/components/alerts/alert-detail';
import { RefreshWhile } from '@/components/refresh-while';
import { alertsBell, getAlertDetail } from '@/lib/alerts/read';
import { NotFoundError } from '@/lib/errors';
import { requestCtx } from '@/lib/server/api';

export const metadata: Metadata = { title: 'Alert' };

export default async function AlertPage({ params }: { readonly params: Promise<{ id: string }> }) {
  const ctx = await requestCtx();
  if ((await alertsBell(ctx)) === null) notFound();
  const { id } = await params;
  const alert = await getAlertDetail(ctx, id).catch((error: unknown) => {
    if (error instanceof NotFoundError) notFound();
    throw error;
  });
  return (
    <div className="mx-auto flex w-full max-w-[1320px] flex-col px-[16px] pb-[48px] pt-[16px] sm:px-[28px]">
      <RefreshWhile active={alert.status === 'Open'} />
      <AlertDetail alert={alert} />
    </div>
  );
}
