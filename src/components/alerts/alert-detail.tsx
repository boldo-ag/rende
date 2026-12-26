/**
 * UM ALERTA ABERTO (`/alerts/<id>`, marco 12, o desenho do artifact): o que o Rende viu, as sugestões com a
 * conta de cada uma (a recomendada com borda roxa; a da nuvem pede confirmação com o preço), o que o Planner diz,
 * como a conta foi feita e o histórico. Tudo pronto de `getAlertDetail` (`src/lib/alerts/read.ts`).
 */

import type { Route } from 'next';
import Link from 'next/link';

import { Chip, Icon } from '@/components/ui';
import { HINT_LOOSE, PAGE_TITLE, SECTION_TITLE } from '@/components/ui/classes';
import type { AlertDetailView } from '@/lib/alerts/read';

import { AlertStateButtons, SuggestionButton } from './alert-buttons';
import { VERDICT_TEXT } from './alert-tone';

const CARD = 'flex flex-col gap-[12px] rounded-surface bg-card px-[20px] py-[18px]';

function Suggestions({ alert }: { readonly alert: AlertDetailView }) {
  // "Open job" já está no "What Rende saw".
  const items = alert.data.suggestions.filter((item) => item.id !== 'open' || alert.job === null);
  if (items.length === 0) return null;
  return (
    <section className={CARD}>
      <h2 className={SECTION_TITLE}>Suggestions</h2>
      <div className="grid gap-[12px] [grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr))]">
        {items.map((item) => (
          <div className={`flex flex-col gap-[10px] rounded-r14 bg-sunken px-[16px] py-[14px] ${item.recommended ? 'border border-brand' : ''}`} key={item.id}>
            {item.badge === null ? null : (
              <span className={`w-max rounded-full px-[8px] py-[2px] fs-10.5 font-bold ${item.action.kind === 'cloud' ? 'bg-caution-soft text-caution' : 'bg-brand-soft text-brand-text'}`}>{item.badge}</span>
            )}
            <span className="fs-14 font-semibold text-fg">{item.title}</span>
            <span className={HINT_LOOSE}>{item.text}</span>
            {item.outcomes.length === 0 ? null : (
              <span className="flex flex-col gap-[3px] fs-12">
                {item.outcomes.map((outcome) => (
                  <span className={`font-semibold ${outcome.tone === 'neutral' ? 'text-fg-secondary' : VERDICT_TEXT[outcome.tone]}`} key={outcome.text}>
                    {outcome.text}
                  </span>
                ))}
              </span>
            )}
            {alert.canAct ? (
              <span className="mt-[2px] flex">
                <SuggestionButton
                  alertId={alert.id}
                  confirm={item.action.kind === 'cloud' ? { title: `${item.title}?`, body: item.outcomes.map((outcome) => outcome.text).join(' · ') } : null}
                  size="sm"
                  suggestion={{ id: item.id, button: item.button, href: item.action.kind === 'link' ? item.action.href : null, strong: item.recommended }}
                />
              </span>
            ) : null}
          </div>
        ))}
      </div>
      <p className={`m-0 ${HINT_LOOSE}`}>Nothing changes until an admin clicks. The cloud button asks again, with the price.</p>
    </section>
  );
}

export function AlertDetail({ alert }: { readonly alert: AlertDetailView }) {
  return (
    <div className="flex flex-col gap-[20px]">
      <Link className="flex w-max items-center gap-[6px] fs-12 font-semibold text-brand-text no-underline" href="/alerts">
        <Icon name="back" size={13} />
        Alerts
      </Link>
      <div className="flex flex-wrap items-start gap-x-[20px] gap-y-[12px]">
        <span className="flex min-w-0 flex-[1_1_520px] flex-col gap-[8px]">
          <Chip dot tone={alert.tone}>
            {alert.level}
          </Chip>
          <h1 className={PAGE_TITLE}>{alert.title}</h1>
          <span className="fs-12 text-fg-tertiary">{alert.meta}</span>
        </span>
        <AlertStateButtons alertId={alert.id} open={alert.status === 'Open'} />
      </div>
      <div className="flex flex-wrap items-start gap-[16px]">
        <div className="flex min-w-0 flex-[999_1_640px] flex-col gap-[16px]">
          <section className={CARD}>
            <h2 className={SECTION_TITLE}>What Rende saw</h2>
            <p className="m-0 fs-13 leading-[1.5] text-fg">{alert.detail}</p>
            {alert.data.facts.length === 0 ? null : (
              <ul className="m-0 flex list-none flex-col gap-[6px] p-0">
                {alert.data.facts.map((fact) => (
                  <li className="rounded-r10 bg-sunken px-[12px] py-[9px] fs-12 text-fg-secondary" key={fact}>
                    {fact}
                  </li>
                ))}
              </ul>
            )}
            {alert.job === null ? null : (
              <Link className="w-max fs-12 font-semibold text-brand-text no-underline hover:underline" href={`/jobs/${alert.job.number}` as Route} prefetch={false}>
                Open job #{alert.job.number}
              </Link>
            )}
          </section>
          <Suggestions alert={alert} />
        </div>
        <aside className="flex min-w-0 flex-[1_1_320px] flex-col gap-[16px]">
          {alert.data.planner.length === 0 ? null : (
            <section className={CARD}>
              <h2 className={SECTION_TITLE}>From Planner</h2>
              {alert.data.planner.map((fact, index) => (
                <div className={`flex flex-col gap-[3px] ${index === 0 ? '' : 'border-t border-edge pt-[10px]'}`} key={`${fact.project}-${index}`}>
                  <span className="fs-13 font-semibold">
                    {fact.project}
                    {fact.jobCode === null ? null : <span className="font-normal text-fg-tertiary"> · {fact.jobCode}</span>}
                  </span>
                  {fact.lines.map((line) => (
                    <span className="fs-12 text-fg-secondary" key={line}>
                      {line}
                    </span>
                  ))}
                  {fact.verdict === null ? null : <span className={`fs-12 font-semibold ${VERDICT_TEXT[fact.verdict.tone]}`}>{fact.verdict.text}</span>}
                </div>
              ))}
            </section>
          )}
          <section className={CARD}>
            <h2 className={SECTION_TITLE}>How Rende worked it out</h2>
            {alert.data.planner.length === 0 ? null : <span className={HINT_LOOSE}>Render deadline: the Planner date (no time means the end of that day) minus 4 h for post.</span>}
            <span className={HINT_LOOSE}>End: frames left × minutes per frame ÷ the GPUs taking jobs, after the jobs ahead in the queue.</span>
            <span className={HINT_LOOSE}>A cloud GPU counts as 0.875 of a tower GPU; a cloud machine takes about 10 minutes to start rendering.</span>
          </section>
          <section className={CARD}>
            <h2 className={SECTION_TITLE}>History</h2>
            {alert.history.map((item, index) => (
              <span className="flex gap-[10px] fs-12" key={`${item.when}-${index}`}>
                <span className="w-[86px] flex-none text-fg-tertiary">{item.when}</span>
                <span className="text-fg-secondary">{item.text}</span>
              </span>
            ))}
          </section>
        </aside>
      </div>
    </div>
  );
}
