/**
 * `/machines` — as máquinas de render: a tabela (`src/components/machines/machines-table.tsx`),
 * que se atualiza a cada 5 s enquanto alguma está viva. O admin liga e desliga, dá token novo e
 * cria máquina ("Add machine", que mostra o token uma vez). Marco 7: quem aluga máquinas mexe nos
 * dois switches das dele; o locador de fora vê só as dele, e a tela vira "My machines".
 */

import type { Metadata } from 'next';

import { AddMachine } from '@/components/machines/add-machine';
import { MachinesTable } from '@/components/machines/machines-table';
import { RefreshWhile } from '@/components/refresh-while';
import { Empty, Icon } from '@/components/ui';
import { PAGE_TITLE } from '@/components/ui/classes';
import { listMachines } from '@/lib/machines/read';
import { requestCtx } from '@/lib/server/api';

export const metadata: Metadata = { title: 'Machines' };

export default async function MachinesPage() {
  const list = await listMachines(await requestCtx());
  const { rows, canManage, active } = list;
  return (
    // Mais larga que as outras telas (1280px): a tabela de máquinas, com o respiro das tabelas e os dois
    // switches, pede ~1650px para caber inteira sem rolar de lado (pedido do time, 14/10/2026).
    <div className="mx-auto flex w-full max-w-[1720px] flex-col gap-[20px] px-[16px] pb-[48px] pt-[16px] sm:px-[28px]">
      <RefreshWhile active={active} />
      <div className="flex flex-wrap items-end gap-x-[20px] gap-y-[12px]">
        <h1 className={PAGE_TITLE}>{list.onlyMine ? 'My machines' : 'Machines'}</h1>
        {list.cloud === null ? null : (
          // "Cloud now" (marco 11): o que a nuvem custa agora e hoje.
          <span className="flex items-center gap-[8px] self-center rounded-full bg-card px-[12px] py-[6px] fs-11.5 text-fg-secondary">
            <Icon name="cloud" size={14} />
            Cloud now:
            <strong className="font-semibold text-fg">
              {list.cloud.machines === 1 ? '1 machine' : `${list.cloud.machines} machines`} · {list.cloud.rate}
            </strong>
            · {list.cloud.today} today
          </span>
        )}
        {canManage ? <AddMachine /> : null}
      </div>
      {rows.length === 0 ? (
        <section className="rounded-surface bg-card">
          <Empty description="Render machines appear here once an admin adds them and the Rende agent is running on them." icon="machines" title="No machines yet" />
        </section>
      ) : (
        <MachinesTable list={list} />
      )}
    </div>
  );
}
