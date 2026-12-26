/**
 * Como a lista de jobs aparece (`/jobs`): na tabela (o padrão, pedido do time em 14/10) ou em
 * cartões, como os projetos de outro app nosso. Fica num cookie de cada navegador, que a tela de servidor lê (`jobs-view-toggle.tsx` grava).
 */

export const JOBS_VIEW_COOKIE = 'rende-jobs-view';

export type JobsView = 'cards' | 'table';

export function jobsViewOf(value: string | undefined): JobsView {
  return value === 'cards' ? 'cards' : 'table';
}

/** O switch "Only mine" da busca (21/10/2026): ligado fica num cookie, como a vista. */
export const JOBS_MINE_COOKIE = 'rende-jobs-mine';

export function jobsMineOf(value: string | undefined): boolean {
  return value === '1';
}

/**
 * O endereço da lista com a busca e a página (13/11/2026): `/jobs?q=cedar&limit=100`. Sem busca e na
 * primeira página, só `/jobs`.
 */
export function jobsListHref(pathname: string, input: { readonly q?: string; readonly limit?: number }): string {
  const params = new URLSearchParams();
  const q = input.q?.trim() ?? '';
  if (q !== '') params.set('q', q);
  if (input.limit !== undefined && input.limit > 50) params.set('limit', String(input.limit));
  const query = params.toString();
  return query === '' ? pathname : `${pathname}?${query}`;
}
