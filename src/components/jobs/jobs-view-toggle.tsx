'use client';

/**
 * Cartões ou tabela, em `/jobs` — o segmentado da grade/lista dos arquivos de outro app nosso. A escolha vai
 * num cookie (`JOBS_VIEW_COOKIE`, um ano) para a tela de servidor já nascer com ela, sem piscar; e a
 * tela se redesenha na hora.
 */

import { useRouter } from 'next/navigation';

import { Icon } from '@/components/ui';
import { Segmented } from '@/components/ui/segmented';
import { JOBS_VIEW_COOKIE, type JobsView } from '@/lib/jobs/view';

const OPTIONS = [
  { value: 'table', label: <Icon name="list" size={14} />, ariaLabel: 'Table', title: 'Table' },
  { value: 'cards', label: <Icon name="grid" size={14} />, ariaLabel: 'Cards', title: 'Cards' },
] as const;

export function JobsViewToggle({ view }: { readonly view: JobsView }) {
  const router = useRouter();
  return (
    <Segmented<JobsView>
      item="h-[28px] w-[38px] fs-11"
      label="View"
      onChange={(next) => {
        document.cookie = `${JOBS_VIEW_COOKIE}=${next}; path=/; max-age=31536000; SameSite=Lax`;
        router.refresh();
      }}
      options={OPTIONS}
      track="paper"
      value={view}
    />
  );
}
