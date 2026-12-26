'use client';

/**
 * "TEST ON A MACHINE" (22/12/2026, etapa 7): o texto que está no editor, salvo ou não, numa máquina escolhida. Com
 * um job, ela renderiza um frame da cena dele, entre uma tarefa e outra; sem job, só procura o programa.
 */

import { Chip } from '@/components/ui';
import { FIELD, FIELD_LABEL, HINT_LOOSE, OVERLINE, SECTION_TITLE } from '@/components/ui/classes';
import { PillButton } from '@/components/ui/pill';
import { TEST_LABEL, TEST_TONE } from '@/lib/recipes/labels';
import type { RecipeCheck, TestMachine, TestRow } from '@/lib/recipes/settings';

import { RendererTestResult } from './renderer-test-result';
import { useRendererTest } from './use-renderer-test';

const INPUT = `${FIELD} h-[34px] w-full fs-12`;

export function RendererTest({ yaml, check, machines, tests, onPassed }: { readonly yaml: string; readonly check: RecipeCheck | null; readonly machines: readonly TestMachine[]; readonly tests: readonly TestRow[]; readonly onPassed: () => void }) {
  const test = useRendererTest({ yaml, machines, onPassed });
  const ready = check !== null && check.id !== null && test.machine !== '' && !test.busy && !test.running;
  return (
    <section className="flex flex-col gap-[12px] rounded-surface bg-card px-[20px] py-[18px]">
      <h2 className={SECTION_TITLE}>Test on a machine</h2>
      <p className={`m-0 ${HINT_LOOSE}`}>Runs the text in the editor, saved or not. The machine takes it between two tasks, and a failed test does not count against any job.</p>
      <label className="flex flex-col gap-[6px]">
        <span className={FIELD_LABEL}>Machine</span>
        <select className={INPUT} onChange={(event) => test.setMachine(event.currentTarget.value)} value={test.machine}>
          {machines.map((machine) => (
            <option key={machine.name} value={machine.name}>
              {machine.name}
              {machine.note === null ? '' : ` (${machine.note})`}
            </option>
          ))}
        </select>
      </label>
      <div className="flex gap-[10px]">
        <label className="flex min-w-0 flex-1 flex-col gap-[6px]">
          <span className={FIELD_LABEL}>Scene from the job</span>
          <select className={INPUT} onChange={(event) => test.setJob(event.currentTarget.value)} value={test.job}>
            <option value="">No scene: only look for the program</option>
            {(check?.jobs ?? []).map((job) => (
              <option key={job.number} value={job.number}>
                #{job.number} {job.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex w-[84px] flex-none flex-col gap-[6px]">
          <span className={FIELD_LABEL}>Frame</span>
          <input className={INPUT} disabled={test.job === ''} inputMode="numeric" onChange={(event) => test.setFrame(event.currentTarget.value.replace(/[^0-9-]/gu, ''))} placeholder="First" value={test.frame} />
        </label>
      </div>
      <PillButton className="self-start" disabled={!ready} onClick={test.start}>
        {test.busy || test.running ? 'Testing…' : 'Test'}
      </PillButton>
      {test.error === null ? null : (
        <p className="m-0 fs-11.5 text-destructive" role="alert">
          {test.error}
        </p>
      )}
      {test.notes.map((note) => (
        <p className="m-0 rounded-r10 bg-caution-soft px-[12px] py-[8px] fs-11.5 leading-[1.5] text-caution" key={note}>
          {note}
        </p>
      ))}
      {test.started ? <RendererTestResult test={test.test} /> : null}
      {tests.length === 0 ? null : (
        <div className="flex flex-col gap-[4px] border-t border-edge pt-[12px]">
          <span className={OVERLINE}>Last tests</span>
          {tests.map((row) => (
            <button className="flex cursor-pointer items-center gap-[10px] rounded-r9 border-0 bg-transparent px-[6px] py-[5px] text-left hover:bg-ink-hover" key={row.id} onClick={() => test.open(row.id)} type="button">
              <Chip tone={TEST_TONE[row.status]}>{TEST_LABEL[row.status]}</Chip>
              <span className="min-w-0 truncate fs-11 text-fg-secondary">{row.note}</span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
