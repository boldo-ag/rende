'use client';

/**
 * O EDITOR DE UMA RECEITA (22/12/2026, etapa 7 de notas internas): à esquerda, o YAML com a
 * conferência embaixo (o erro leva à linha) e o "Save"; à direita, o que a página põe (quem pode usar, as
 * máquinas), o que a receita roda nas máquinas e o teste. O estado mora em `use-renderer-editor.ts`; a regra, em
 * `src/lib/recipes/settings.ts`.
 */

import { useRef, type ReactNode } from 'react';

import { Icon } from '@/components/ui';
import { HINT_LOOSE, OVERLINE, SECTION_TITLE } from '@/components/ui/classes';
import { pill, PillButton } from '@/components/ui/pill';
import type { TestMachine, TestRow } from '@/lib/recipes/settings';

import { RendererTest } from './renderer-test';
import { showLine, useRendererEditor, type RendererEditorState } from './use-renderer-editor';

const CARD = 'flex flex-col gap-[12px] rounded-surface bg-card px-[20px] py-[18px]';

function CheckList({ editor, onLine }: { readonly editor: RendererEditorState; readonly onLine: (line: number) => void }) {
  const { shown } = editor;
  if (shown === null) return <p className={`m-0 ${HINT_LOOSE}`}>{editor.error ?? 'Checking…'}</p>;
  const issues = [...shown.errors.map((issue) => ({ ...issue, bad: true })), ...shown.warnings.map((issue) => ({ ...issue, bad: false }))];
  if (issues.length === 0) return shown.id === null ? null : <p className="m-0 flex items-center gap-[8px] fs-12 text-positive"><Icon name="done" size={13} />The recipe is right. No errors, no warnings.</p>;
  return (
    <ul aria-label="Problems" className="m-0 flex list-none flex-col gap-[4px] p-0">
      {issues.map((issue) => {
        const line = issue.line;
        return (
          <li className={`flex items-start gap-[10px] rounded-r10 px-[12px] py-[8px] fs-11.5 leading-[1.5] ${issue.bad ? 'bg-destructive-soft text-destructive' : 'bg-caution-soft text-caution'}`} key={`${issue.path}:${issue.message}`}>
            {line === undefined ? null : (
              <button className="flex-none cursor-pointer border-0 bg-transparent p-0 font-semibold text-inherit underline" onClick={() => onLine(line)} type="button">
                Line {line}
              </button>
            )}
            <span className="min-w-0 break-words">
              {issue.path === '' ? '' : <span className="font-mono">{issue.path}: </span>}
              {issue.message}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function SaveBar({ editor }: { readonly editor: RendererEditorState }) {
  const { check, shown } = editor;
  const next = check?.nextVersion ?? null;
  return (
    <div className="flex flex-wrap items-center gap-[12px] border-t border-edge pt-[14px]">
      <span className="min-w-0 flex-1 fs-11.5 leading-[1.5] text-fg-secondary">
        {check === null ? 'Checking…' : (check.saveBlock ?? (check.exists ? `New jobs use version ${check.version} after you save. Old jobs keep theirs.` : 'A new renderer. It is saved off: nobody can use it until you turn it on.'))}
      </span>
      {next === null ? null : (
        <PillButton onClick={() => editor.setVersion(next)} size="sm">
          Use version {next}
        </PillButton>
      )}
      <PillButton disabled={!editor.canSave} onClick={editor.save} tone="filled">
        {editor.saving ? 'Saving…' : shown === null || shown.version === null || shown.saveBlock !== null ? 'Save' : `Save version ${shown.version}`}
      </PillButton>
    </div>
  );
}

function Runs({ editor }: { readonly editor: RendererEditorState }) {
  const runs = editor.shown?.runs ?? [];
  if (runs.length === 0) return null;
  return (
    <section className={CARD}>
      <h2 className={SECTION_TITLE}>What it runs on the machines</h2>
      {runs.map((run) => (
        <div className="flex min-w-0 flex-col gap-[4px]" key={run.when}>
          <span className={OVERLINE}>{run.when}</span>
          <pre className="m-0 max-h-[180px] overflow-auto whitespace-pre-wrap break-words rounded-r10 bg-sunken px-[12px] py-[8px] font-mono fs-10.5 leading-[1.5] text-fg-secondary">{run.command}</pre>
        </div>
      ))}
    </section>
  );
}

export function RendererEditor({
  initial,
  heading,
  machines,
  tests,
  children,
}: {
  readonly initial: string;
  /** O título do cartão do texto e, ao lado, as versões. */
  readonly heading: ReactNode;
  readonly machines: readonly TestMachine[];
  readonly tests: readonly TestRow[];
  readonly children?: ReactNode;
}) {
  const editor = useRendererEditor(initial);
  const box = useRef<HTMLTextAreaElement>(null);
  return (
    <div className="grid items-start gap-[20px] lg:grid-cols-[minmax(0,1fr)_400px]">
      <section className={CARD}>
        <div className="flex flex-wrap items-center gap-[10px]">
          {heading}
          <label className={`${pill('paper', 'sm')} ml-auto`}>
            <Icon name="upload" size={12} />
            Open a file
            <input
              accept=".yaml,.yml"
              className="sr-only"
              onChange={(event) => {
                editor.openFile(event.currentTarget.files?.[0]);
                event.currentTarget.value = '';
              }}
              type="file"
            />
          </label>
        </div>
        <textarea
          aria-label="Recipe (YAML)"
          className="min-h-[520px] w-full resize-y whitespace-pre rounded-r14 border-0 bg-sunken px-[14px] py-[12px] font-mono fs-11.5 leading-[1.55] text-fg outline-none focus-visible:outline-2 focus-visible:outline-brand"
          onChange={(event) => editor.setYaml(event.currentTarget.value)}
          ref={box}
          spellCheck={false}
          value={editor.yaml}
          wrap="off"
        />
        <CheckList editor={editor} onLine={(line) => showLine(box.current, line)} />
        {editor.error === null || editor.shown === null ? null : (
          <p className="m-0 fs-11.5 text-destructive" role="alert">
            {editor.error}
          </p>
        )}
        <SaveBar editor={editor} />
      </section>
      <div className="flex min-w-0 flex-col gap-[20px]">
        {children}
        <RendererTest check={editor.check} machines={machines} onPassed={editor.recheck} tests={tests} yaml={editor.yaml} />
        <Runs editor={editor} />
      </div>
    </div>
  );
}
