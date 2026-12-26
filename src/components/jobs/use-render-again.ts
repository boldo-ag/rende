'use client';

/**
 * O ESTADO DO "RENDER AGAIN" (`render-again.tsx`): o diálogo preenchido com o job de antes, os frames
 * em "Range" (o primeiro e o último, 14/10/2026: o Loom da farm antiga foi do 230 ao 350) ou em
 * "List" (o texto, `1-50, 60, 100-200x2`), a quantidade sempre à vista, e o envio. Quem confere tudo
 * é o servidor (`renderAgain`); a frase dele volta como `error`.
 */

import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { messageOf, renderJobAgain } from '@/lib/client/api';
import { framesPlan, rangePlan, rangeText, simpleRange, type FramesInput } from '@/lib/jobs/draft-rules';
import type { AgainDefaults } from '@/lib/jobs/read';

/** Os campos como o job de antes deixou: a faixa simples vira "Range"; o resto, "List". */
function initialFields(defaults: AgainDefaults) {
  const range = simpleRange(defaults.frames);
  return {
    name: defaults.name,
    input: (defaults.frames === '' || range !== null ? 'range' : 'list') as FramesInput,
    first: range === null ? '' : String(range.first),
    last: range === null ? '' : String(range.last),
    list: defaults.frames,
    priority: String(defaults.priority),
    renderer: defaults.recipe,
  };
}

export type AgainFields = ReturnType<typeof initialFields>;

export function useRenderAgain(number: number, defaults: AgainDefaults) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState(() => initialFields(defaults));
  const plan = fields.input === 'range' ? rangePlan(fields.first, fields.last) : framesPlan({ framesMode: 'custom', frames: fields.list }, null);

  function edit(change: Partial<AgainFields>): void {
    setFields((current) => ({ ...current, ...change }));
  }

  function show(): void {
    setFields(initialFields(defaults));
    setError(null);
    setOpen(true);
  }

  async function send(): Promise<void> {
    if (plan.count === null || fields.name.trim() === '') return;
    setBusy(true);
    setError(null);
    try {
      const frames = fields.input === 'range' ? rangeText(fields.first, fields.last) : fields.list;
      const created = await renderJobAgain(number, { name: fields.name, frames, priority: Number(fields.priority), recipe: fields.renderer });
      setOpen(false);
      router.push(`/jobs/${created.number}`);
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(false);
    }
  }

  return { open, close: () => setOpen(false), show, busy, error, fields, edit, plan, send };
}
