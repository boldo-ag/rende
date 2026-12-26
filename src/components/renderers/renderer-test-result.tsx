'use client';

/**
 * O RESULTADO DE UM TESTE DE RECEITA (22/12/2026, etapa 7): a frase, a miniatura do frame e, atrás de um clique, o
 * comando, as linhas do log que bateram com cada padrão, os arquivos e o fim do log — o mesmo do `test_result`.
 */

import type { ReactNode } from 'react';

import { Chip } from '@/components/ui';
import { HINT_LOOSE, OVERLINE } from '@/components/ui/classes';
import { TEST_LABEL, TEST_TONE } from '@/lib/recipes/labels';
import type { RecipeTestView } from '@/lib/recipes/tests';

const PRE = 'm-0 max-h-[260px] overflow-auto whitespace-pre-wrap break-all rounded-r10 bg-sunken px-[12px] py-[8px] font-mono fs-10.5 leading-[1.5] text-fg-secondary';

function Lines({ label, lines, children }: { readonly label: string; readonly lines: readonly string[]; readonly children?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-[4px]">
      <span className={OVERLINE}>{label}</span>
      {lines.length === 0 ? <span className={HINT_LOOSE}>{children ?? 'No line matched.'}</span> : <pre className={PRE}>{lines.join('\n')}</pre>}
    </div>
  );
}

export function RendererTestResult({ test }: { readonly test: RecipeTestView | null }) {
  if (test === null) return <p className={`m-0 ${HINT_LOOSE}`}>Asking the machine…</p>;
  const { result } = test;
  const matches = result?.matches;
  return (
    <div className="flex flex-col gap-[10px]" role="status">
      <span className="flex items-start gap-[10px]">
        <Chip dot tone={TEST_TONE[test.status]}>
          {TEST_LABEL[test.status]}
        </Chip>
        <span className="min-w-0 break-words fs-11.5 leading-[1.5] text-fg">{test.summary}</span>
      </span>
      {/* A imagem do teste vem do servidor com a sessão: o `next/image` não serve aqui. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {test.hasPreview && result !== null ? <img alt={`Frame ${test.frame ?? ''} of the test`} className="w-full rounded-r10" src={`/api/recipes/tests/${test.id}/preview`} /> : null}
      {result === null ? null : (
        <details className="flex flex-col">
          <summary className="cursor-pointer fs-11.5 font-semibold text-brand-text">What happened on the machine</summary>
          <div className="flex flex-col gap-[12px] pt-[10px]">
            <Lines label="Program" lines={result.detect.exe === null ? result.detect.looked : [`${result.detect.exe}${result.detect.version === null ? '' : ` (${result.detect.version})`}`]} />
            {result.render === null ? null : <Lines label={`Command (${result.render.seconds} s, exit code ${result.render.exitCode ?? 'none'})`} lines={[result.render.command.join(' ')]} />}
            {result.render === null || matches === undefined ? null : (
              <>
                <Lines label="frame_started" lines={matches.frameStarted.slice(0, 3)} />
                <Lines label={`progress (${matches.progress.count} lines)`} lines={matches.progress.last === null ? [] : [matches.progress.last]} />
                <Lines label="frame_done" lines={matches.frameDone.slice(0, 3)} />
                {[...matches.error, ...matches.nodeError, ...matches.noLicense].length === 0 ? null : <Lines label="error" lines={[...matches.error, ...matches.nodeError, ...matches.noLicense]} />}
                <Lines label={`Files (${result.outputs.matched} match outputs)`} lines={result.outputs.files.map((file) => file.name)}>
                  It left no files.
                </Lines>
              </>
            )}
            {result.logTail === '' ? null : <Lines label="End of the log" lines={[result.logTail]} />}
          </div>
        </details>
      )}
    </div>
  );
}
