'use client';

/**
 * O TOPO DE `/jobs` COM A BUSCA (21/10/2026, pedido do time): o título, a busca ("Search jobs", que
 * começa com 3 caracteres e aceita erro de digitação) e o switch "Only mine" ao lado dela, e embaixo a
 * tabela ou os cartões só com o que ficou.
 *
 * AOS POUCOS (13/11/2026): a tela recebe os jobs não terminados e os 50 últimos que terminaram, e o "Load
 * more" no fim pede mais 50 (`?limit=`). A busca vai ao servidor (`?q=`, 300 ms depois da última tecla) e acha
 * em todos os jobs; enquanto isso, `filterJobs` filtra aqui o que a tela já tem, para a resposta sair na hora.
 * O "Only mine" fica num cookie (`JOBS_MINE_COOKIE`), que o servidor lê.
 */

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from 'react';

import { SearchField } from '@/components/search-field';
import { Empty } from '@/components/ui';
import { PAGE_TITLE } from '@/components/ui/classes';
import { pill } from '@/components/ui/pill';
import { Toggle } from '@/components/ui/toggle';
import type { JobRow } from '@/lib/jobs/read';
import { filterJobs, isSearching } from '@/lib/jobs/search';
import { JOBS_MINE_COOKIE, jobsListHref, type JobsView } from '@/lib/jobs/view';

import { JobsCards } from './jobs-cards';
import { JobsTable } from './jobs-table';

export interface JobsBrowserProps {
  readonly rows: readonly JobRow[];
  readonly view: JobsView;
  readonly initialMine: boolean;
  /** Quantos terminados (ou achados) vieram, e se há mais. */
  readonly limit: number;
  readonly more: boolean;
  /** A busca que o servidor fez, ou `null`. */
  readonly query: string | null;
  /** O lado direito do topo (a vista, "New upscale job", "New job"). */
  readonly actions: ReactNode;
}

/** A espera depois da última tecla antes de perguntar ao servidor. */
const SEARCH_DEBOUNCE_MS = 300;

export function JobsBrowser({ rows, view, initialMine, limit, more, query: serverQuery, actions }: JobsBrowserProps) {
  const router = useRouter();
  const pathname = usePathname();
  const [query, setQuery] = useState(serverQuery ?? '');
  const [mine, setMine] = useState(initialMine);
  const [pending, startTransition] = useTransition();
  const shown = useMemo(() => filterJobs(rows, query, mine), [rows, query, mine]);
  const filtering = mine || isSearching(query);

  // A busca vai à barra (e ao servidor) 300 ms depois da última tecla. Menos de 3 letras: sem busca.
  const asked = useRef(serverQuery ?? '');
  useEffect(() => {
    const wanted = isSearching(query) ? query.trim() : '';
    if (wanted === asked.current) return undefined;
    const timer = window.setTimeout(() => {
      asked.current = wanted;
      startTransition(() => router.replace(jobsListHref(pathname, { q: wanted }), { scroll: false }));
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query, pathname, router]);

  const toggleMine = (on: boolean): void => {
    setMine(on);
    document.cookie = `${JOBS_MINE_COOKIE}=${on ? '1' : '0'}; path=/; max-age=31536000; SameSite=Lax`;
    startTransition(() => router.refresh());
  };
  const clear = (): void => {
    setQuery('');
    toggleMine(false);
  };
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-[20px] gap-y-[12px]">
        <h1 className={PAGE_TITLE}>Jobs</h1>
        <div className="flex flex-wrap items-center gap-x-[16px] gap-y-[8px]">
          <SearchField className="w-[260px]" clearable onChange={setQuery} placeholder="Search jobs" value={query} />
          <Toggle onChange={toggleMine} on={mine}>
            <span className="fs-12 font-semibold text-fg-secondary">Only mine</span>
          </Toggle>
          {filtering ? (
            <span className="fs-11 tabular-nums text-fg-tertiary" data-testid="jobs-shown">
              {pending ? 'Searching…' : `${shown.length}${more ? '+' : ''} ${shown.length === 1 && !more ? 'job' : 'jobs'}`}
            </span>
          ) : null}
        </div>
        <div className="ml-auto flex items-center gap-[10px]">{actions}</div>
      </div>
      {rows.length === 0 && !filtering ? (
        <section className="rounded-surface bg-card">
          <Empty description="Scenes you send to the farm will show up here, with their frames and progress." icon="jobs" title="No jobs yet" />
        </section>
      ) : shown.length === 0 ? (
        <section className="rounded-surface bg-card">
          <Empty
            action={
              <button className={pill('paper', 'sm')} onClick={clear} type="button">
                Clear the filters
              </button>
            }
            description={pending ? 'Searching all jobs…' : isSearching(query) ? `Nothing matches “${query.trim()}”${mine ? ' in your jobs' : ''}.` : 'You have not sent a job yet.'}
            icon="search"
            title="No jobs here"
          />
        </section>
      ) : (
        <>
          {view === 'cards' ? <JobsCards rows={shown} /> : <JobsTable rows={shown} />}
          {more ? (
            <Link className={`${pill('paper')} self-center`} href={jobsListHref(pathname, { q: serverQuery ?? '', limit: limit + 50 })} prefetch={false} scroll={false}>
              Load more
            </Link>
          ) : null}
        </>
      )}
    </>
  );
}
