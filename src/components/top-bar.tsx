'use client';

/**
 * A BARRA DO TOPO do Rende — o desenho da barra de outro app nosso (`src/components/top-bar.tsx` de lá):
 * sem fundo próprio, com 17px de ar em cima e embaixo. Na linha única, a marca (o ícone do app,
 * que leva aos jobs; a palavra "Rende" até 16/10/2026), o menu principal — Jobs · Machines · Reports (marco 7: só para o admin
 * e para quem aluga máquina), o de agora no fundo `papel` —
 * e, à direita, o sininho dos alertas (marco 12, só o admin) e o avatar de quem entrou (o tema mora no menu
 * dele desde 21/10/2026).
 *
 * Ela mora no layout `(app)` (em outro app nosso cada tela desenha a sua, por causa das migalhas; aqui
 * ainda não há migalha). Quem está logado chega por props do layout, que é quem lê a sessão, e
 * com ele a saída (`signOutPath`, o `/api/conta/sair` do pacote da Conta, quando ela está ligada).
 *
 * As classes `ui-shell__header` e `ui-shell__brand` são as âncoras da casca no `globals.css`.
 */

import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { AccountMenu, type AccountUser } from '@/components/account-menu';
import { AlertsBell } from '@/components/alerts/alerts-bell';
import { AppMark } from '@/components/ui/app-mark';
import type { Bell } from '@/lib/alerts/read';
import type { AccountLink } from '@/lib/auth/account-links';

/** As seções do painel, na ordem do menu; as do admin no login próprio (`sectionLinks`) entram no meio. */
const FIRST = [
  { href: '/jobs', label: 'Jobs' },
  { href: '/machines', label: 'Machines' },
] as const;
const REPORTS = { href: '/reports', label: 'Reports' } as const;

/** O item do menu principal (o mesmo de outro app nosso). */
const MENU_ITEM = 'block whitespace-nowrap rounded-full px-[10px] py-[5px] fs-12 no-underline transition-colors duration-150 hover:bg-ink-hover';

/** A seção de um caminho: a própria página ou qualquer coisa debaixo dela. */
const isIn = (pathname: string, href: string): boolean => pathname === href || pathname.startsWith(`${href}/`);

export function TopBar({ user, signOutPath, reports = false, links = [], sections = [], bell = null }: { readonly user: AccountUser; readonly signOutPath?: string; readonly reports?: boolean; readonly links?: readonly AccountLink[]; readonly sections?: readonly AccountLink[]; readonly bell?: Bell | null }) {
  const pathname = usePathname();
  return (
    <header className="ui-shell__header flex h-auto flex-none items-center gap-[4px] px-[16px] py-[17px]">
      <Link aria-label="Rende — Jobs" className="ui-shell__brand mr-[12px] flex flex-none items-center no-underline" href="/jobs">
        <AppMark label={null} size={28} />
      </Link>
      <nav aria-label="Sections" className="flex min-w-0 items-center gap-[4px] overflow-x-auto [scrollbar-width:none]">
        {[...FIRST, ...sections, ...(reports ? [REPORTS] : [])].map((section) => {
          const here = isIn(pathname, section.href);
          return (
            <Link aria-current={here ? 'page' : undefined} className={`flex-none ${MENU_ITEM} ${here ? 'bg-card font-semibold text-fg hover:bg-card' : 'text-fg-tertiary'}`} href={section.href} key={section.href}>
              {section.label}
            </Link>
          );
        })}
      </nav>
      <div className="ml-auto flex flex-none items-center gap-[10px]">
        {bell === null ? null : <AlertsBell bell={bell} />}
        <AccountMenu links={links} signOutPath={signOutPath} user={user} />
      </div>
    </header>
  );
}
