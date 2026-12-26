'use client';

/**
 * A volta para os primeiros passos, no alto das telas a que eles levam, enquanto a farm não está pronta (25/12/2026).
 * Mora no layout: a mesma faixa em cada passo, e nenhuma tela precisa saber dela.
 */

import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { Icon } from '@/components/ui';

const PLACES = ['/settings/renderers', '/machines', '/settings/people', '/jobs/new'] as const;

export function BackToSteps({ done, total }: { readonly done: number; readonly total: number }) {
  const pathname = usePathname();
  if (!PLACES.some((place) => pathname === place || pathname.startsWith(`${place}/`))) return null;
  return (
    <nav aria-label="Getting started" className="flex px-[16px] pt-[4px] sm:px-[28px]">
      <Link className="flex items-center gap-[8px] rounded-full bg-brand-soft px-[14px] py-[7px] fs-12 font-semibold text-brand-text no-underline" href="/welcome">
        <Icon name="back" size={12} />
        Back to getting started
        <span className="font-normal">
          {done} of {total} done
        </span>
      </Link>
    </nav>
  );
}
