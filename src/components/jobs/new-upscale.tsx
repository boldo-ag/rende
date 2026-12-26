'use client';

/**
 * A TELA "NEW UPSCALE JOB" (marco 10): à esquerda, o zip de imagens (soltar, quantas imagens, as
 * primeiras da lista, a barra do upload com o "Cancel upload"); à direita, o formulário — nome, 2× ou 4× (com o Remacri),
 * prioridade, "para quem" — e "Upscale N images". O estado é `use-new-upscale.ts`.
 */

import { useFarm } from '@/components/farm-context';
import { Icon, Progress } from '@/components/ui';
import { FIELD, FIELD_LABEL, HINT, HINT_LOOSE, SECTION_TITLE } from '@/components/ui/classes';
import { pill, PillButton } from '@/components/ui/pill';
import { Segmented } from '@/components/ui/segmented';
import type { BillingChoice } from '@/lib/jobs/billing';
import { formatBytes } from '@/lib/uploads/progress';

import { billingOptions, type BillingPick } from './draft-fields';
import { SceneDrop } from './scene-drop';
import { useNewUpscale, type NewUpscaleApi } from './use-new-upscale';

const INPUT = `${FIELD} h-[36px] fs-12`;

const SCALES = [
  { value: '2', label: '2×' },
  { value: '4', label: '4×' },
] as const;

/** Quantas imagens da lista aparecem antes do "and 30 more". */
const SHOWN = 12;

function ImagesPanel({ api }: { readonly api: NewUpscaleApi }) {
  const { file, images, phase, progress } = api;
  if (file === null) return null;
  const percent = progress.total === 0 ? 0 : progress.loaded / progress.total;
  // Com todas as partes no R2, o job está nascendo: o "Cancel upload" some.
  const finishing = progress.total > 0 && progress.loaded >= progress.total;
  return (
    <section className="flex flex-col gap-[14px] rounded-surface bg-card px-[20px] py-[18px]">
      <div className="flex flex-wrap items-center gap-[12px]">
        <span className="flex size-[36px] items-center justify-center rounded-full bg-brand-soft text-brand-text">
          <Icon name="image" size={16} />
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="truncate fs-13 font-semibold text-fg">{file.name}</span>
          <span className="fs-11.5 text-fg-tertiary">
            {images.length} image{images.length === 1 ? '' : 's'} at the top of the zip · {formatBytes(file.size)}
          </span>
        </span>
        {phase === 'ready' || phase === 'failed' ? (
          <button className={`${pill('paper', 'xs')} ml-auto`} onClick={api.reset} type="button">
            Choose another zip
          </button>
        ) : null}
      </div>
      {phase === 'uploading' ? (
        <span className="flex items-center gap-[12px]">
          <Progress className="flex-1" label="Upload" value={percent} />
          <span className="whitespace-nowrap fs-11.5 tabular-nums text-fg-secondary">
            {finishing ? 'Finishing the upload…' : `Uploading ${Math.round(percent * 100)}% · ${formatBytes(progress.loaded)} of ${formatBytes(progress.total)}`}
          </span>
          {finishing ? null : (
            <button className={pill('paperDanger', 'xs')} onClick={api.cancel} type="button">
              Cancel upload
            </button>
          )}
        </span>
      ) : null}
      <ul className="m-0 flex list-none flex-col gap-[4px] p-0">
        {images.slice(0, SHOWN).map((name) => (
          <li className="truncate fs-12 tabular-nums text-fg-secondary" key={name}>
            {name}
          </li>
        ))}
        {images.length > SHOWN ? <li className={HINT}>and {images.length - SHOWN} more</li> : null}
      </ul>
      <p className={`m-0 ${HINT_LOOSE}`}>Only the images at the top of the zip are upscaled (PNG, JPG or WebP). Images inside folders are skipped. Each one comes out as a PNG with the same name.</p>
    </section>
  );
}

function UpscaleFields({ api, billingChoice }: { readonly api: NewUpscaleApi; readonly billingChoice: BillingChoice }) {
  const farm = useFarm();
  const { form, edit } = api;
  const busy = api.phase === 'uploading';
  return (
    <section className="flex flex-col gap-[16px] rounded-surface bg-card px-[20px] py-[18px]">
      <h2 className={SECTION_TITLE}>Upscale settings</h2>
      <label className="flex flex-col gap-[6px]">
        <span className={FIELD_LABEL}>Name</span>
        <input className={INPUT} maxLength={200} onChange={(event) => edit({ name: event.currentTarget.value })} value={form.name} />
      </label>
      <div className="flex flex-col gap-[6px]">
        <span className={FIELD_LABEL}>Scale</span>
        <Segmented<'2' | '4'> label="Scale" onChange={(pick) => edit({ scale: pick === '4' ? 4 : 2 })} options={SCALES} value={form.scale === 4 ? '4' : '2'} />
        <span className={HINT}>Enlarges each image with the Remacri model.</span>
      </div>
      {billingChoice === 'choose' ? (
        <div className="flex flex-col gap-[6px]">
          <span className={FIELD_LABEL}>For</span>
          <Segmented<BillingPick> label="For" onChange={(billing) => edit({ billing: billing === '' ? null : billing })} options={billingOptions(farm)} value={form.billing ?? ''} />
        </div>
      ) : billingChoice === 'personal' ? (
        <span className={HINT}>This job runs on your machines only.</span>
      ) : null}
      <label className="flex flex-col gap-[6px]">
        <span className={FIELD_LABEL}>Priority</span>
        <input className={INPUT} inputMode="numeric" onChange={(event) => edit({ priority: event.currentTarget.value })} title={`0 to ${api.priorityCeiling}`} value={form.priority} />
      </label>
      <PillButton disabled={api.blockReason !== null || busy} onClick={() => void api.send()} tone={api.blockReason === null ? 'filled' : 'inert'}>
        {busy ? 'Uploading…' : api.images.length === 0 ? 'Upscale' : `Upscale ${api.images.length} image${api.images.length === 1 ? '' : 's'} ${form.scale}×`}
      </PillButton>
      {api.blockReason === null || api.phase === 'empty' ? null : <p className={`m-0 ${HINT_LOOSE}`}>{api.blockReason}</p>}
      {api.error === null || api.phase === 'empty' ? null : (
        <p className="m-0 fs-11.5 text-destructive" role="alert">
          {api.error}
        </p>
      )}
    </section>
  );
}

export function NewUpscale({ priorityCeiling, billingChoice }: { readonly priorityCeiling: number; readonly billingChoice: BillingChoice }) {
  const api = useNewUpscale(priorityCeiling, billingChoice);
  const dropping = api.phase === 'empty' || api.phase === 'reading';
  return (
    <div className="grid items-start gap-[20px] lg:grid-cols-[minmax(0,1fr)_360px]">
      <div className="flex min-w-0 flex-col gap-[20px]">
        {dropping ? (
          <SceneDrop
            accept=".zip"
            busy={api.phase === 'reading'}
            busyTitle="Reading the zip…"
            error={api.error}
            hint="A .zip with the images (PNG, JPG or WebP) at the top of it. It goes straight to the farm storage."
            onFile={(file) => void api.pick(file)}
            title="Drop the images zip here"
          />
        ) : (
          <ImagesPanel api={api} />
        )}
      </div>
      <UpscaleFields api={api} billingChoice={billingChoice} />
    </div>
  );
}
