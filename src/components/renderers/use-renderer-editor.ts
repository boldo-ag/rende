'use client';

/**
 * O estado do editor de uma receita (22/12/2026, etapa 7): o texto, a conferência do servidor (meio segundo depois
 * da última tecla), o arquivo que a pessoa escolheu ("Import") e o "Save". Salvar abre a versão que nasceu.
 */

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

import { useToast } from '@/components/ui';
import { checkRecipe, messageOf, saveRecipe } from '@/lib/client/api';
import type { RecipeCheck } from '@/lib/recipes/settings';

const WAIT_MS = 500;

/** Seleciona a linha do erro na caixa do texto. */
export function showLine(area: HTMLTextAreaElement | null, line: number): void {
  if (area === null) return;
  const lines = area.value.split('\n');
  const start = lines.slice(0, line - 1).reduce((sum, text) => sum + text.length + 1, 0);
  area.focus();
  area.setSelectionRange(start, start + (lines[line - 1]?.length ?? 0));
  area.scrollTop = Math.max(0, (area.scrollHeight / lines.length) * (line - 5));
}

export function useRendererEditor(initial: string) {
  const router = useRouter();
  const toast = useToast();
  const [yaml, setYaml] = useState(initial);
  const [check, setCheck] = useState<{ readonly of: string; readonly result: RecipeCheck } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** Sobe 1 para conferir de novo o mesmo texto (um teste acabou de passar). */
  const [round, setRound] = useState(0);

  useEffect(() => {
    let stop = false;
    const timer = window.setTimeout(() => {
      checkRecipe(yaml).then(
        (result) => {
          if (stop) return;
          setCheck({ of: yaml, result });
          setError(null);
        },
        (caught: unknown) => (stop ? undefined : setError(messageOf(caught))),
      );
    }, WAIT_MS);
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [yaml, round]);

  // Sair com o texto mudado pede confirmação ao navegador.
  useEffect(() => {
    if (yaml === initial || saving) return undefined;
    const warn = (event: BeforeUnloadEvent): void => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [yaml, initial, saving]);

  const current = check !== null && check.of === yaml ? check.result : null;

  async function save(): Promise<void> {
    setSaving(true);
    setError(null);
    try {
      const saved = await saveRecipe(yaml);
      toast.show({ message: saved.created ? `${saved.id} is saved, and off. Test it, then turn it on.` : `Saved as version ${saved.version}.` });
      router.push(`/settings/renderers/${saved.id}`);
      router.refresh();
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setSaving(false);
    }
  }

  return {
    yaml,
    setYaml,
    /** A conferência do texto de agora; `null` enquanto ela não chega. */
    check: current,
    /** A última que chegou: a tela não pisca enquanto a pessoa digita. */
    shown: check?.result ?? null,
    error,
    saving,
    canSave: !saving && current !== null && current.saveBlock === null,
    save: () => void save(),
    recheck: () => setRound((value) => value + 1),
    /** "Use version 4": troca só o número do campo `version`. */
    setVersion: (version: number) => setYaml((text) => text.replace(/^version:[ \t]*\d+/mu, `version: ${version}`)),
    openFile: (file: File | undefined) => void file?.text().then(setYaml, () => setError('Could not read this file.')),
  };
}

export type RendererEditorState = ReturnType<typeof useRendererEditor>;
