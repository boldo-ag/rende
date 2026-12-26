/** A lista dos primeiros passos: o feito com o visto, o próximo em destaque. A mesma no `/welcome` e no topo de `/jobs`. */

import Link from 'next/link';

import { Icon } from '@/components/ui';
import type { FirstStep, FirstSteps } from '@/lib/people/first-steps';

function StepMark({ step, number }: { readonly step: FirstStep; readonly number: number }) {
  const tone = step.done ? 'bg-positive-soft text-positive' : 'bg-brand-soft text-brand-text';
  return <span className={`flex size-[28px] flex-none items-center justify-center rounded-full fs-12 font-semibold ${tone}`}>{step.done ? <Icon label="Done" name="done" size={13} /> : number}</span>;
}

export function FirstStepsList({ view, className = 'bg-card hover:bg-raised' }: { readonly view: FirstSteps; readonly className?: string }) {
  return (
    <ol className="m-0 flex list-none flex-col gap-[10px] p-0">
      {view.steps.map((step, index) => (
        <li key={step.href}>
          <Link className={`flex items-center gap-[16px] rounded-surface px-[20px] py-[16px] no-underline ${className} ${step === view.next ? 'outline-2 outline-brand' : ''}`} href={step.href}>
            <StepMark number={index + 1} step={step} />
            <span className="flex min-w-0 flex-1 flex-col gap-[3px]">
              <span className={`fs-13 font-semibold ${step.done ? 'text-fg-secondary' : 'text-fg'}`}>{step.title}</span>
              <span className="fs-12 leading-[1.5] text-fg-secondary">{step.text}</span>
            </span>
            {step === view.next ? <span className="flex-none fs-11.5 font-semibold text-brand-text">Next</span> : null}
            <Icon name="forward" size={14} />
          </Link>
        </li>
      ))}
    </ol>
  );
}
