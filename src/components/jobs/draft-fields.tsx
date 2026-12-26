'use client';

/**
 * O FORMULÁRIO DO ENVIO: nome (vem do arquivo), para quem (marco 7: só quem aluga máquina para a empresa
 * escolhe, sem padrão), frames ("da cena" ou digitados), take (da lista do probe), frames por tarefa,
 * prioridade (até o teto do papel) e prazo — e o "Render". O botão só
 * vale quando `sendBlockReason` (`src/lib/jobs/draft-rules.ts`) não tem objeção; a razão aparece
 * embaixo dele. O estado mora em `use-new-job.ts`.
 *
 * A QUANTIDADE de frames fica sempre à vista (14/10/2026): embaixo dos frames e no botão ("Render
 * 331 frames"), e a cena em "Current Frame" ganha o aviso em laranja.
 *
 * O UPSCALE (marco 10): Off, 2× ou 4×, com o Remacri, depois do último frame. O original fica, e a
 * versão aumentada vai em `upscaled/`.
 */

import { useFarm } from '@/components/farm-context';
import { companyLabel, companyName, type Farm } from '@/lib/farm';
import { FIELD, FIELD_LABEL, HINT, HINT_LOOSE, OPTIONAL, SECTION_TITLE } from '@/components/ui/classes';
import { PillButton } from '@/components/ui/pill';
import { Segmented } from '@/components/ui/segmented';
import { currentFrameWarning, frameCountLabel, type FramesMode } from '@/lib/jobs/draft-rules';

import { JobProject } from './job-project';
import type { NewJobApi } from './use-new-job';

const FRAME_MODES = [
  { value: 'scene', label: 'From the scene' },
  { value: 'custom', label: 'Custom' },
] as const satisfies ReadonlyArray<{ value: FramesMode; label: string }>;

const INPUT = `${FIELD} h-[36px] fs-12`;

type UpscalePick = 'off' | '2' | '4';
const UPSCALE_OPTIONS = [
  { value: 'off', label: 'Off' },
  { value: '2', label: '2×' },
  { value: '4', label: '4×' },
] as const satisfies ReadonlyArray<{ value: UpscalePick; label: string }>;

const UPSCALE_HINT: Readonly<Record<UpscalePick, string>> = {
  off: 'The frames come out at the render size.',
  '2': 'After the render, the main images are upscaled 2× with Remacri, into upscaled/. The originals stay.',
  '4': 'After the render, the main images are upscaled 4× with Remacri, into upscaled/. The originals stay.',
};

/** O que cada renderizador faz (21/12/2026): os do Cinema 4D têm a frase; os outros, a do nome. */
const RENDERER_HINT: Readonly<Record<string, string>> = {
  'c4d-redshift': 'Cinema 4D renders the frames with Redshift, as always.',
};

/** A frase do renderizador escolhido. */
export function rendererHint(renderers: readonly { readonly id: string; readonly name: string }[], id: string): string {
  return RENDERER_HINT[id] ?? `The frames render with ${renderers.find((renderer) => renderer.id === id)?.name ?? id}.`;
}

/** Para quem (marco 7). `''`: ainda não escolheu (nenhum marcado). */
export type BillingPick = 'COMPANY' | 'PERSONAL' | '';

/** As opções e a frase de "For" (a locação, marco 7), com o nome da empresa (etapa 8a). */
export function billingOptions(farm: Farm): ReadonlyArray<{ readonly value: BillingPick; readonly label: string }> {
  return [
    { value: 'COMPANY', label: companyLabel(farm) },
    { value: 'PERSONAL', label: 'Me (my machines)' },
  ];
}

function billingHint(farm: Farm, pick: BillingPick): string {
  if (pick === '') return 'Pick one: it decides which machines render it.';
  return pick === 'COMPANY' ? `Runs on any machine available to ${companyName(farm)}.` : `Runs on your machines only, and ${companyName(farm)} does not pay for it.`;
}

export function DraftFields({ api }: { readonly api: NewJobApi }) {
  const farm = useFarm();
  const { form, edit, draft, frames } = api;
  const current = draft?.takes.find((take) => take.current) ?? null;
  return (
    <section className="flex flex-col gap-[16px] rounded-surface bg-card px-[20px] py-[18px]">
      <h2 className={SECTION_TITLE}>Render settings</h2>
      <label className="flex flex-col gap-[6px]">
        <span className={FIELD_LABEL}>Name</span>
        <input className={INPUT} data-testid="job-name" maxLength={200} onChange={(event) => edit({ name: event.currentTarget.value })} value={form.name} />
      </label>
      {/* Marco 12: o projeto do Planner (de onde vem o prazo dos alertas), já sugerido pelo nome. */}
      {draft === null || draft.planner.choices === null ? null : (
        <div className="flex flex-col gap-[6px]">
          <span className={FIELD_LABEL}>Planner project</span>
          <JobProject planner={draft.planner} key={draft.number} number={draft.number} />
        </div>
      )}
      {draft?.billingChoice === 'choose' ? (
        <div className="flex flex-col gap-[6px]">
          <span className={FIELD_LABEL}>For</span>
          <Segmented<BillingPick> label="For" onChange={(billing) => edit({ billing: billing === '' ? null : billing })} options={billingOptions(farm)} value={form.billing ?? ''} />
          <span className={HINT}>{billingHint(farm, form.billing ?? '')}</span>
        </div>
      ) : draft?.billingChoice === 'personal' ? (
        <span className={HINT}>This job runs on your machines only.</span>
      ) : null}
      <div className="flex flex-col gap-[6px]">
        <span className={FIELD_LABEL}>Frames</span>
        <Segmented label="Frames" onChange={(framesMode) => edit({ framesMode })} options={FRAME_MODES} value={form.framesMode} />
        {form.framesMode === 'custom' ? (
          <input className={INPUT} onChange={(event) => edit({ frames: event.currentTarget.value })} placeholder="1-100, 120, 200-300x2" spellCheck={false} value={form.frames} />
        ) : null}
        <span className={HINT} data-testid="frames-note">
          {frames.note}
        </span>
        {api.currentFrame === null ? null : (
          <span className="fs-11.5 text-caution" data-testid="current-frame-warning">
            {currentFrameWarning(api.currentFrame)}
          </span>
        )}
      </div>
      {(draft?.takes.length ?? 0) > 1 ? (
        // Mais de um take (22/10/2026): marque quantos quiser; um job por take, todos na mesma pasta do Drive.
        <fieldset className="m-0 flex flex-col gap-[6px] border-0 p-0">
          <legend className={`mb-[6px] ${FIELD_LABEL}`}>Takes</legend>
          {(draft?.takes ?? []).map((candidate) => {
            const on = api.marked.includes(candidate.name);
            return (
              <label className="flex cursor-pointer items-center gap-[9px] rounded-r9 px-[2px] py-[3px] fs-12 text-fg hover:bg-ink-hover" key={candidate.name}>
                <input
                  checked={on}
                  className="size-[15px] flex-none cursor-pointer accent-brand"
                  onChange={(event) => edit({ takes: event.currentTarget.checked ? [...api.marked, candidate.name] : api.marked.filter((name) => name !== candidate.name) })}
                  type="checkbox"
                />
                <span className="min-w-0 flex-1 truncate">
                  {candidate.name}
                  {candidate.current ? <span className="text-fg-tertiary"> (current)</span> : null}
                </span>
                {candidate.frames === null ? null : <span className="fs-11 tabular-nums text-fg-tertiary">{candidate.frames}</span>}
              </label>
            );
          })}
          <span className={HINT}>Each take becomes its own job{farm.drive ? ', delivered to the same Drive folder' : ''}.</span>
        </fieldset>
      ) : (
        <label className="flex flex-col gap-[6px]">
          <span className={FIELD_LABEL}>Take</span>
          <select className={INPUT} disabled={draft === null || draft.takes.length === 0} onChange={(event) => edit({ take: event.currentTarget.value === '' ? null : event.currentTarget.value })} value={form.take ?? ''}>
            <option value="">{current === null ? 'Current take' : `Current take (${current.name})`}</option>
            {(draft?.takes ?? []).map((candidate) => (
              <option key={candidate.name} value={candidate.name}>
                {candidate.name}
                {candidate.frames === null ? '' : ` · ${candidate.frames}`}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="flex flex-col gap-[6px]">
        <span className={FIELD_LABEL}>Priority</span>
        <input className={INPUT} inputMode="numeric" onChange={(event) => edit({ priority: event.currentTarget.value })} title={`0 to ${draft?.priorityCeiling ?? 75}`} value={form.priority} />
      </label>
      {farm.upscale ? (
        <div className="flex flex-col gap-[6px]">
          <span className={FIELD_LABEL}>Upscale</span>
          <Segmented<UpscalePick>
            label="Upscale"
            onChange={(pick) => edit({ upscale: pick === 'off' ? 0 : pick === '2' ? 2 : 4 })}
            options={UPSCALE_OPTIONS}
            value={form.upscale === 0 ? 'off' : form.upscale === 2 ? '2' : '4'}
          />
          <span className={HINT} data-testid="upscale-note">
            {UPSCALE_HINT[form.upscale === 0 ? 'off' : form.upscale === 2 ? '2' : '4']}
          </span>
        </div>
      ) : null}
      {/* O seletor só com mais de um renderizador para quem olha (21/12/2026). */}
      {draft !== null && draft.renderers.length > 1 ? (
        <div className="flex flex-col gap-[6px]">
          <span className={FIELD_LABEL}>Renderer</span>
          <Segmented<string> label="Renderer" onChange={(renderer) => edit({ renderer })} options={draft.renderers.map((renderer) => ({ value: renderer.id, label: renderer.name }))} value={form.renderer} />
          <span className={HINT} data-testid="renderer-note">
            {rendererHint(draft.renderers, form.renderer)}
          </span>
        </div>
      ) : null}
      <label className="flex flex-col gap-[6px]">
        <span className={FIELD_LABEL}>
          Deadline <span className={OPTIONAL}>optional</span>
        </span>
        <input className={INPUT} onChange={(event) => edit({ deadline: event.currentTarget.value })} type="datetime-local" value={form.deadline} />
      </label>
      <PillButton data-testid="render-button" disabled={api.blockReason !== null || api.busy} onClick={() => void api.send()} tone={api.blockReason === null ? 'filled' : 'inert'}>
        {api.busy ? 'Sending…' : frames.count === null ? 'Render' : `Render ${frameCountLabel(frames.count)}${frames.jobs > 1 ? ` in ${frames.jobs} jobs` : ''}`}
      </PillButton>
      {api.blockReason === null ? null : (
        <p className={`m-0 ${HINT_LOOSE}`} data-testid="render-blocked">
          {api.blockReason}
        </p>
      )}
      {api.error === null || api.phase === 'empty' ? null : (
        <p className="m-0 fs-11.5 text-destructive" role="alert">
          {api.error}
        </p>
      )}
    </section>
  );
}
