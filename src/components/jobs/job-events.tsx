/**
 * A LINHA DO TEMPO do job: os últimos eventos, do mais novo para o mais velho — a frase, quem fez
 * (a pessoa, a máquina, ou `Rende`, o worker) e quando.
 */

import type { EventRow } from '@/lib/jobs/read';

export function JobEvents({ events }: { readonly events: readonly EventRow[] }) {
  return (
    <ol className="m-0 flex list-none flex-col p-0">
      {events.map((event) => (
        <li className="flex items-baseline gap-[12px] border-b border-edge py-[8px] last:border-b-0" key={event.id}>
          <span className="min-w-0 flex-1 fs-12 leading-[1.45] text-fg">{event.message}</span>
          <span className="flex-none whitespace-nowrap fs-10.5 text-fg-tertiary">
            {event.who} · {event.when}
          </span>
        </li>
      ))}
    </ol>
  );
}
