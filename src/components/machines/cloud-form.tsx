'use client';

/**
 * A PARTE "CLOUD" DO "ADD MACHINE" (marco 11):
 * a placa (os modelos do catálogo, com o preço por placa), quantas placas (1, 2, 4, 8, com o preço da
 * máquina e o estoque de agora; o que falta fica apagado), quando desligar e o custo por hora e por dia.
 * O estado mora em `use-add-machine.ts`; o catálogo, em `src/lib/cloud/catalog.ts`. Acima dele, o provedor
 * (`CloudProviderPicker`, 30/10/2026): cada um tem o estoque dele. Os renderizadores (22/12/2026, etapa 6): o que a
 * VM instala, um ou mais; sem o Cinema 4D, ela não usa licença da Maxon. Com ele, a tela diz que ligar a máquina
 * aceita os termos da Maxon (23/12/2026, etapa 9c): o instalador da VM os aceita sozinho.
 */

import { FIELD_LABEL, HINT_LOOSE } from '@/components/ui/classes';
import { Segmented } from '@/components/ui/segmented';
import { formatUsd, IDLE_MINUTES, machineNote, type CloudModel, type ModelTag } from '@/lib/cloud/catalog';
import type { CloudOptions } from '@/lib/cloud/vms';

import { RendererPicker } from './renderer-picker';

const TAG: Readonly<Record<Exclude<ModelTag, null>, { readonly text: string; readonly className: string }>> = {
  best: { text: 'Best cost per frame', className: 'bg-brand-soft text-brand-text' },
  big: { text: 'Scenes over 48 GB', className: 'bg-brand-soft text-brand-text' },
  slow: { text: 'About 1.8× slower', className: 'bg-raised text-fg-secondary' },
};

const SHUTDOWN = [
  { value: 'idle', label: `When idle for ${IDLE_MINUTES} min` },
  { value: 'hand', label: 'Only by hand' },
] as const;

/**
 * Massed ou Shadeform (30/10/2026): trocar busca as placas do outro. Fica fora do `CloudForm` para continuar
 * na tela quando o provedor escolhido não responde (`unavailable`). Com um provedor só, nada.
 */
export function CloudProviderPicker({ options, onProvider, loading }: { readonly options: CloudOptions; readonly onProvider: (provider: string) => void; readonly loading: boolean }) {
  if (options.providers.length < 2) return null;
  return (
    <div className="flex flex-col gap-[6px]">
      <span className={FIELD_LABEL}>Cloud</span>
      <span className="flex items-center gap-[10px]">
        <Segmented
          className="w-fit"
          item="h-[28px] px-[12px] fs-11"
          label="Cloud"
          onChange={onProvider}
          options={options.providers.map((provider) => ({ value: provider.name as string, label: provider.label }))}
          value={options.provider ?? ''}
        />
        {loading ? <span className={HINT_LOOSE}>Asking what it has…</span> : null}
      </span>
    </div>
  );
}

/** O modelo e o tamanho do produto escolhido. */
function chosen(models: readonly CloudModel[], product: string) {
  for (const model of models) {
    const size = model.sizes.find((item) => item.product === product);
    if (size !== undefined) return { model, size };
  }
  return null;
}

/** O produto que a tela escolhe para um modelo: o mesmo número de placas, ou o primeiro que tem. */
export function productFor(model: CloudModel, gpus: number): string | null {
  const same = model.sizes.find((size) => size.gpus === gpus && size.available > 0 && size.cents !== null);
  return (same ?? model.sizes.find((size) => size.available > 0 && size.cents !== null))?.product ?? null;
}

export function CloudForm({
  options,
  product,
  onProduct,
  idle,
  onIdle,
  recipes,
  onRecipes,
}: {
  readonly options: CloudOptions;
  readonly product: string;
  readonly onProduct: (product: string) => void;
  readonly idle: boolean;
  readonly onIdle: (idle: boolean) => void;
  readonly recipes: readonly string[];
  readonly onRecipes: (recipes: readonly string[]) => void;
}) {
  const pick = chosen(options.models, product);
  const cents = pick?.size.cents ?? null;
  const gpus = pick?.size.gpus ?? 0;
  const maxon = options.renderers.some((item) => item.maxonLicense && recipes.includes(item.id));
  return (
    <div className="flex flex-col gap-[16px]">
      <RendererPicker onRecipes={onRecipes} recipes={recipes} renderers={options.renderers} />
      <div className="flex flex-col gap-[6px]">
        <span className={FIELD_LABEL}>GPU</span>
        <ul aria-label="GPU" className="m-0 flex list-none flex-col gap-[4px] p-0">
          {options.models.map((model) => {
            const on = pick?.model.id === model.id;
            const from = model.sizes.find((size) => size.cents !== null)?.cents ?? null;
            const target = productFor(model, gpus || 4);
            const tag = model.tag === null ? null : TAG[model.tag];
            return (
              <li key={model.id}>
                <button
                  aria-pressed={on}
                  className={`flex h-[40px] w-full cursor-pointer items-center gap-[10px] rounded-r10 border px-[12px] text-left fs-12 disabled:cursor-default disabled:opacity-40 ${on ? 'border-brand bg-raised' : 'border-edge hover:bg-ink-hover'}`}
                  disabled={target === null}
                  onClick={() => target !== null && onProduct(target)}
                  type="button"
                >
                  <span aria-hidden className={`size-[14px] flex-none rounded-full ${on ? 'border-[4px] border-brand' : 'border-[1.5px] border-fg-muted'}`} />
                  <span className="min-w-0 truncate whitespace-nowrap font-semibold text-fg">{model.label}</span>
                  <span className="flex-none whitespace-nowrap text-fg-tertiary">{model.vramGB} GB</span>
                  {tag === null ? null : <span className={`flex-none whitespace-nowrap rounded-full px-[8px] py-[2px] fs-10 font-semibold ${tag.className}`}>{tag.text}</span>}
                  <span className="ml-auto flex-none whitespace-nowrap tabular-nums text-fg-secondary">{target === null ? 'Out of stock' : from === null ? '' : `from ${formatUsd(from)}/h`}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>

      {pick === null ? null : (
        <div className="flex flex-col gap-[6px]">
          <span className={FIELD_LABEL}>GPUs in the machine</span>
          <div className="grid grid-cols-4 gap-[6px]">
            {pick.model.sizes.map((size) => {
              const out = size.available === 0 || size.cents === null;
              const on = size.product === product;
              return (
                <button
                  aria-pressed={on}
                  className={`flex cursor-pointer flex-col items-start gap-[2px] rounded-r10 border px-[12px] py-[8px] text-left disabled:cursor-default disabled:opacity-40 ${on ? 'border-brand bg-raised' : 'border-edge hover:bg-ink-hover'}`}
                  disabled={out}
                  key={size.product}
                  onClick={() => onProduct(size.product)}
                  type="button"
                >
                  <span className="fs-12.5 font-bold text-fg">{size.gpus}×</span>
                  <span className="fs-11 tabular-nums text-fg-secondary">{size.cents === null ? '—' : `${formatUsd(size.cents)}/h`}</span>
                  <span className={`fs-10 ${out ? 'text-destructive' : 'text-fg-tertiary'}`}>{out ? 'Out of stock' : `${size.available} available`}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="flex flex-col gap-[6px]">
        <span className={FIELD_LABEL}>Shut it down</span>
        <Segmented className="w-fit" item="h-[28px] px-[12px] fs-11" label="Shut it down" onChange={(value) => onIdle(value === 'idle')} options={SHUTDOWN} value={idle ? 'idle' : 'hand'} />
      </div>

      {cents === null ? null : (
        <div className="flex flex-col gap-[4px] rounded-r14 bg-sunken px-[14px] py-[12px]">
          <span className="flex items-baseline gap-[8px]">
            <span className="fs-16 font-bold tabular-nums text-fg">{formatUsd(cents)}</span>
            <span className="fs-11.5 text-fg-tertiary">per hour · about US$ {Math.round((cents * 24) / 100)} per day</span>
          </span>
          <span className={HINT_LOOSE}>
            {machineNote(gpus, maxon)}
            {idle ? ` · shuts down after ${IDLE_MINUTES} minutes with nothing to render` : ''}
          </span>
          {maxon ? (
            <span className={HINT_LOOSE}>
              It installs Cinema 4D and Redshift. By turning it on, you accept{' '}
              <a className="font-semibold text-brand-text no-underline hover:underline" href="https://www.maxon.net/en/legal/eula" rel="noreferrer" target="_blank">
                the terms of Maxon
              </a>
              .
            </span>
          ) : null}
        </div>
      )}
    </div>
  );
}
