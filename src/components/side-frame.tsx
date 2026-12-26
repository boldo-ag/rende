'use client';

/**
 * A BARRA LATERAL DAS PÁGINAS (o desenho da barra do projeto de outro app nosso) — a da página do job (16/10/2026) e a da
 * página da máquina (17/10/2026), uma peça só: à esquerda, um cartão de 228 px com os blocos (um título em caps,
 * a conta, as linhas com a bolinha do estado), e à direita a página. 12 px de respiro entre os dois.
 *
 *   - FIXA (17/10/2026): o cartão
 *     fica parado enquanto a página rola, com a altura da área da página (o `<main>` que rola, medido aqui:
 *     muda com a faixa do app do Mac e com a janela) menos 16 px em cima e 12 embaixo; a lista rola por dentro.
 *   - Cada linha numa linha só (`…` no fim; o nome inteiro no `title`). A da página aberta em `raised` e 600.
 *   - Esconder: o botão no canto do primeiro bloco, ou ⌘\ (`use-sidebar.ts`, lembrado num cookie, o mesmo nas
 *     duas páginas). Escondida, o botão redondo "Show sidebar" aparece no começo da página (`SidebarOpener`).
 *   - No celular ela não aparece (nem o botão).
 *
 * `<Link prefetch={false}>`: sem isso o Next buscaria de antemão cada página da barra.
 *
 * Dentro do app da casa (23/10/2026) o cartão vira o vidro do app da casa (`data-side-frame`, pelo `globals.css`).
 */

import type { Route } from 'next';
import Link from 'next/link';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';

import { Icon } from '@/components/ui';
import { OVERLINE } from '@/components/ui/classes';
import { roundButton } from '@/components/ui/pill';
import { useSidebar } from '@/components/use-sidebar';

/** A cor da bolinha. */
export type SideDot = 'brand' | 'muted' | 'caution' | 'positive' | 'destructive' | 'off';

/** Literais: o Tailwind lê o código-fonte. */
const DOT: Readonly<Record<SideDot, string>> = {
  brand: 'bg-brand',
  muted: 'bg-fg-muted',
  caution: 'bg-caution',
  positive: 'bg-positive',
  destructive: 'bg-destructive',
  off: 'bg-sunken',
};

export interface SideItem {
  readonly key: string;
  readonly href: string;
  /** O que vem antes do nome, em tabular (`#34`), ou nada. */
  readonly lead: string | null;
  readonly name: string;
  readonly dot: SideDot;
  readonly current: boolean;
  /** O texto do `title` (a linha inteira). */
  readonly title: string;
}

export interface SideGroup {
  readonly key: string;
  readonly label: string;
  readonly count: number | null;
  readonly items: readonly SideItem[];
  /** O link no fim do bloco ("All jobs"). */
  readonly more?: { readonly href: string; readonly label: string };
}

/** Em cima e embaixo do cartão, dentro da área que rola. */
const TOP = 16;
const BOTTOM = 12;

const HEAD_BUTTON = 'ml-auto flex size-[24px] flex-none cursor-pointer items-center justify-center rounded-r8 text-fg-tertiary hover:bg-ink-hover';

const SidebarContext = createContext<{ readonly open: boolean; readonly toggle: () => void } | null>(null);

/** A altura da área que rola (o `<main>` acima deste elemento), acompanhando a janela. `null` antes de medir. */
function useScrollPortHeight(anchor: RefObject<HTMLElement | null>): number | null {
  const [height, setHeight] = useState<number | null>(null);
  useEffect(() => {
    let port: HTMLElement | null = anchor.current?.parentElement ?? null;
    while (port !== null && !/(auto|scroll)/u.test(getComputedStyle(port).overflowY)) port = port.parentElement;
    const target = port ?? document.documentElement;
    const measure = (): void => setHeight(target === document.documentElement ? window.innerHeight : target.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(target);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [anchor]);
  return height;
}

function SideBar({ label, groups, onHide, emptyLabel }: { readonly label: string; readonly groups: readonly SideGroup[]; readonly onHide: () => void; readonly emptyLabel: string }) {
  const ref = useRef<HTMLElement | null>(null);
  const port = useScrollPortHeight(ref);
  const hide = (
    <button aria-label="Hide sidebar" className={HEAD_BUTTON} onClick={onHide} title="Hide sidebar (⌘\)" type="button">
      <Icon name="hideSidebar" size={14} />
    </button>
  );
  return (
    <aside
      aria-label={label}
      data-side-frame=""
      className="sticky hidden max-h-[calc(100dvh-120px)] w-[calc(228px*var(--font-scale))] flex-none self-start overflow-hidden rounded-surface bg-card md:flex"
      ref={ref}
      style={{ top: TOP, marginTop: TOP, ...(port === null ? {} : { height: port - TOP - BOTTOM, maxHeight: 'none' }) }}
    >
      <nav aria-label={label} className="flex min-h-0 w-full flex-col gap-[16px] overflow-y-auto px-[16px] py-[12px]">
        {groups.length === 0 ? (
          <div className="flex items-center pl-[14px] pr-[6px]">
            <span className={OVERLINE}>{emptyLabel}</span>
            {hide}
          </div>
        ) : null}
        {groups.map((group, index) => (
          <div className="flex flex-col gap-[2px]" key={group.key}>
            <div className="flex min-h-[24px] items-center pb-[6px] pl-[14px] pr-[6px]">
              <span className={OVERLINE}>{group.label}</span>
              {group.count === null ? null : <span className="ml-[6px] fs-9.5 tabular-nums text-fg-muted">{group.count}</span>}
              {index === 0 ? hide : null}
            </div>
            <ul className="m-0 flex list-none flex-col gap-[2px] p-0">
              {group.items.map((item) => (
                <li key={item.key}>
                  <Link
                    aria-current={item.current ? 'page' : undefined}
                    className={`flex h-[38px] items-center gap-[8px] rounded-r10 pl-[13px] pr-[14px] fs-11.5 no-underline transition-colors duration-150 ${item.current ? 'bg-raised font-semibold text-fg' : 'text-fg-secondary hover:bg-raised'}`}
                    href={item.href as Route}
                    prefetch={false}
                    title={item.title}
                  >
                    <span aria-hidden className={`size-[7px] flex-none rounded-full ${DOT[item.dot]}`} />
                    {item.lead === null ? null : <span className={`min-w-[26px] flex-none tabular-nums ${item.current ? 'text-fg' : 'text-fg-tertiary'}`}>{item.lead}</span>}
                    <span className="min-w-0 flex-1 truncate">{item.name}</span>
                  </Link>
                </li>
              ))}
            </ul>
            {group.more === undefined ? null : (
              <Link className="flex h-[34px] items-center gap-[6px] rounded-r10 px-[14px] fs-11 text-fg-tertiary no-underline hover:bg-raised hover:text-fg" href={group.more.href as Route} prefetch={false}>
                {group.more.label}
                <Icon name="forward" size={12} />
              </Link>
            )}
          </div>
        ))}
      </nav>
    </aside>
  );
}

export function SideFrame({ label, emptyLabel, groups, initialOpen, children }: { readonly label: string; readonly emptyLabel: string; readonly groups: readonly SideGroup[]; readonly initialOpen: boolean; readonly children: ReactNode }) {
  const sidebar = useSidebar(initialOpen);
  return (
    <SidebarContext.Provider value={sidebar}>
      {/* O respiro de baixo é do conteúdo, não da moldura: na moldura, ele empurraria a barra fixa para cima no fim da página. */}
      <div className="flex gap-[12px] px-[12px]">
        {sidebar.open ? <SideBar emptyLabel={emptyLabel} groups={groups} label={label} onHide={sidebar.toggle} /> : null}
        <div className="min-w-0 flex-1 pb-[48px]">{children}</div>
      </div>
    </SidebarContext.Provider>
  );
}

/** O "Show sidebar" do começo da página, com a barra escondida: o redondo secundário de 32 px. No celular, nada. */
export function SidebarOpener() {
  const sidebar = useContext(SidebarContext);
  if (sidebar === null || sidebar.open) return null;
  return (
    <span className="hidden md:flex">
      <button aria-label="Show sidebar" className={roundButton(32)} onClick={sidebar.toggle} title="Show sidebar (⌘\)" type="button">
        <Icon name="showSidebar" size={15} />
      </button>
    </span>
  );
}
