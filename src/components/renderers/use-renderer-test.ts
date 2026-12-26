'use client';

/**
 * O estado do "Test on a machine" (22/12/2026, etapa 7): a máquina, o job e o frame; manda o texto do editor e
 * pergunta a cada 3 s até o teste acabar. Também abre um teste de antes.
 */

import { useEffect, useState } from 'react';

import { getRecipeTest, messageOf, startRecipeTest } from '@/lib/client/api';
import type { TestMachine } from '@/lib/recipes/settings';
import type { RecipeTestView } from '@/lib/recipes/tests';

const EVERY_MS = 3000;
const going = (test: RecipeTestView | null): boolean => test === null || test.status === 'QUEUED' || test.status === 'RUNNING';

export function useRendererTest({ yaml, machines, onPassed }: { readonly yaml: string; readonly machines: readonly TestMachine[]; readonly onPassed: () => void }) {
  const [machine, setMachine] = useState(machines[0]?.name ?? '');
  const [job, setJob] = useState('');
  const [frame, setFrame] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState<readonly string[]>([]);
  const [testId, setTestId] = useState<string | null>(null);
  const [test, setTest] = useState<RecipeTestView | null>(null);

  useEffect(() => {
    if (testId === null) return undefined;
    let stop = false;
    let timer: number | undefined;
    const ask = async (): Promise<void> => {
      let next: RecipeTestView | null = null;
      try {
        next = await getRecipeTest(testId);
        if (stop) return;
        setTest(next);
        setError(null);
      } catch (caught) {
        if (stop) return;
        setError(messageOf(caught));
      }
      if (going(next)) timer = window.setTimeout(() => void ask(), EVERY_MS);
      else if (next?.status === 'PASSED') onPassed();
    };
    void ask();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
    // `onPassed` muda a cada desenho da tela; o teste acompanhado é só o `testId`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [testId]);

  function open(id: string): void {
    setTest(null);
    setNotes([]);
    setError(null);
    setTestId(id);
  }

  async function start(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const started = await startRecipeTest({ yaml, machine, ...(job === '' ? {} : { job: Number(job) }), ...(job === '' || frame.trim() === '' ? {} : { frame: Number(frame) }) });
      open(started.id);
      setNotes(started.notes);
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(false);
    }
  }

  return { machine, setMachine, job, setJob, frame, setFrame, busy, error, notes, test, running: testId !== null && going(test), started: testId !== null, start: () => void start(), open };
}

export type RendererTestState = ReturnType<typeof useRendererTest>;
