'use client';

/**
 * "RENDER AGAIN" (marco 6): um job novo com a cena deste, sem subir de novo nem analisar de novo. O
 * diálogo vem preenchido com o job de antes (`AgainDefaults`, de `src/lib/jobs/read.ts`); quem confere
 * tudo é o servidor (`renderAgain`, em `src/lib/jobs/commands.ts`), e a frase dele aparece no diálogo.
 * Os frames vão em "Range" (o primeiro e o último frame, o padrão) ou em "List" (o texto, para lista
 * com buraco ou passo), e a quantidade aparece embaixo deles e no botão ("Render 121 frames"). Deu
 * certo: a tela vai para o job novo. O estado mora em `use-render-again.ts`.
 */

import { Dialog, Icon } from '@/components/ui';
import { FIELD, FIELD_LABEL, HINT } from '@/components/ui/classes';
import { PillButton } from '@/components/ui/pill';
import { Segmented } from '@/components/ui/segmented';
import { frameCountLabel, type FramesInput } from '@/lib/jobs/draft-rules';
import type { AgainDefaults } from '@/lib/jobs/read';

import { useRenderAgain } from './use-render-again';

const INPUT = `${FIELD} h-[36px] fs-12`;

const FRAME_INPUTS = [
  { value: 'range', label: 'Range' },
  { value: 'list', label: 'List' },
] as const satisfies ReadonlyArray<{ value: FramesInput; label: string }>;

export function RenderAgain({ number, defaults }: { readonly number: number; readonly defaults: AgainDefaults }) {
  const again = useRenderAgain(number, defaults);
  const { fields, edit, plan } = again;
  return (
    <>
      <PillButton onClick={again.show}>
        <Icon name="retry" size={13} />
        Render again
      </PillButton>
      <Dialog
        footer={
          <>
            <PillButton onClick={again.close} tone="quiet">
              Cancel
            </PillButton>
            <PillButton disabled={again.busy || fields.name.trim() === '' || plan.count === null} onClick={() => void again.send()} tone="filled">
              {again.busy ? 'Sending…' : plan.count === null ? 'Render' : `Render ${frameCountLabel(plan.count)}`}
            </PillButton>
          </>
        }
        onClose={again.close}
        open={again.open}
        size="sm"
        title="Render again"
      >
        <form
          className="flex flex-col gap-[14px]"
          onSubmit={(event) => {
            event.preventDefault();
            void again.send();
          }}
        >
          <p className={`m-0 ${HINT}`}>A new job with the scene of job #{number}, sent to the farm right away. No upload, and no new analysis.</p>
          <label className="flex flex-col gap-[6px]">
            <span className={FIELD_LABEL}>Name</span>
            <input className={INPUT} maxLength={200} onChange={(event) => edit({ name: event.currentTarget.value })} value={fields.name} />
          </label>
          <div className="flex flex-col gap-[6px]">
            <span className={FIELD_LABEL}>Frames</span>
            <Segmented label="Frames" onChange={(input) => edit({ input })} options={FRAME_INPUTS} value={fields.input} />
            {fields.input === 'range' ? (
              <div className="grid grid-cols-2 gap-[12px]">
                <label className="flex flex-col gap-[6px]">
                  <span className={HINT}>First frame</span>
                  <input aria-label="First frame" className={INPUT} inputMode="numeric" onChange={(event) => edit({ first: event.currentTarget.value })} value={fields.first} />
                </label>
                <label className="flex flex-col gap-[6px]">
                  <span className={HINT}>Last frame</span>
                  <input aria-label="Last frame" className={INPUT} inputMode="numeric" onChange={(event) => edit({ last: event.currentTarget.value })} value={fields.last} />
                </label>
              </div>
            ) : (
              <input aria-label="Frame list" className={INPUT} onChange={(event) => edit({ list: event.currentTarget.value })} placeholder="1-100, 120, 200-300x2" spellCheck={false} value={fields.list} />
            )}
            <span className={HINT} data-testid="again-frames-note">
              {plan.note}
            </span>
          </div>
          {/* O renderizador (21/12/2026): só com mais de um para quem olha. */}
          {defaults.renderers.length > 1 ? (
            <div className="flex flex-col gap-[6px]">
              <span className={FIELD_LABEL}>Renderer</span>
              <Segmented<string> label="Renderer" onChange={(renderer) => edit({ renderer })} options={defaults.renderers.map((renderer) => ({ value: renderer.id, label: renderer.name }))} value={fields.renderer} />
            </div>
          ) : null}
          <label className="flex flex-col gap-[6px]">
            <span className={FIELD_LABEL}>Priority</span>
            <input className={INPUT} inputMode="numeric" onChange={(event) => edit({ priority: event.currentTarget.value })} title={`0 to ${defaults.priorityCeiling}`} value={fields.priority} />
          </label>
          {again.error === null ? null : (
            <p className="m-0 fs-11.5 text-destructive" role="alert">
              {again.error}
            </p>
          )}
          <button className="hidden" type="submit" />
        </form>
      </Dialog>
    </>
  );
}
