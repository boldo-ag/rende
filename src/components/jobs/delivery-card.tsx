/**
 * A ENTREGA NO DRIVE do job (0.9.0): o estado (esperando, subindo com a barra, entregue, falhou), a
 * linha de baixo (o progresso, a próxima tentativa com o erro, o que foi entregue), e os botões: o de
 * pedir (só o dono e o admin: "Deliver to Drive", "Deliver again"…) e, depois dele, "Open in Drive" (a
 * pasta do job no Drive, o "Download do Drive" da farm antiga). Desde 16/10/2026 (o time), o "Open in
 * Drive" está sempre ali, apagado enquanto a pasta não existe. Tudo chega pronto de `src/lib/jobs/read.ts`.
 *
 * Sem `'use client'`: só o botão de pedir é client.
 */

import { Chip, Icon, Progress } from '@/components/ui';
import { HINT_LOOSE, SECTION_TITLE_LG } from '@/components/ui/classes';
import { pill } from '@/components/ui/pill';
import type { DeliveryView } from '@/lib/delivery/state';

import { DeliverButton } from './deliver-button';

export function DeliveryCard({ number, delivery, deliver }: { readonly number: number; readonly delivery: DeliveryView | null; readonly deliver: string | null }) {
  if (delivery === null && deliver === null) return null;
  return (
    <section className="flex flex-col gap-[12px] rounded-surface bg-card px-[20px] py-[18px]">
      <div className="flex flex-wrap items-center justify-between gap-[10px]">
        <span className="flex items-center gap-[12px]">
          <h2 className={SECTION_TITLE_LG}>Drive</h2>
          {delivery === null ? null : (
            <Chip dot tone={delivery.tone}>
              {delivery.label}
            </Chip>
          )}
        </span>
        <span className="flex flex-wrap items-center gap-[8px]">
          {deliver === null ? null : <DeliverButton label={deliver} number={number} />}
          {delivery?.folderUrl == null ? (
            <span aria-disabled="true" className={pill('paperOff')} title="The Drive folder shows up after the first delivery">
              <Icon name="external" size={13} />
              Open in Drive
            </span>
          ) : (
            <a className={pill('paper')} href={delivery.folderUrl} rel="noreferrer" target="_blank">
              <Icon name="external" size={13} />
              Open in Drive
            </a>
          )}
        </span>
      </div>
      {delivery?.progress == null ? null : <Progress label={delivery.detail} tone={delivery.tone} value={delivery.progress} />}
      <p className={`m-0 ${HINT_LOOSE}`}>{delivery === null ? 'Not delivered to Drive yet.' : delivery.detail}</p>
    </section>
  );
}
