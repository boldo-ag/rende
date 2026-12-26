'use client';

/**
 * "RENDERERS TO INSTALL" do formulário da nuvem (22/12/2026, etapa 6 de notas internas): o que a VM
 * instala, um ou mais. A regra do que aparece mora em `src/lib/cloud/renderers.ts`.
 */

import { Icon } from '@/components/ui';
import { FIELD_LABEL } from '@/components/ui/classes';
import type { CloudRenderer } from '@/lib/cloud/renderers';

/** Quais renderizadores instalar: uma caixa por um, pelo menos um marcado. Com um só na farm, nada a escolher. */
export function RendererPicker({ renderers, recipes, onRecipes }: { readonly renderers: readonly CloudRenderer[]; readonly recipes: readonly string[]; readonly onRecipes: (recipes: readonly string[]) => void }) {
  if (renderers.length < 2) return null;
  return (
    <div className="flex flex-col gap-[6px]">
      <span className={FIELD_LABEL}>Renderers to install</span>
      <div className="flex flex-wrap gap-[6px]">
        {renderers.map((item) => {
          const on = recipes.includes(item.id);
          return (
            <button
              aria-pressed={on}
              className={`flex h-[32px] cursor-pointer items-center gap-[8px] rounded-r10 border px-[12px] fs-12 font-semibold text-fg disabled:cursor-default ${on ? 'border-brand bg-raised' : 'border-edge hover:bg-ink-hover'}`}
              disabled={on && recipes.length === 1}
              key={item.id}
              onClick={() => onRecipes(on ? recipes.filter((id) => id !== item.id) : [...recipes, item.id])}
              title={on && recipes.length === 1 ? 'The machine needs at least one renderer' : undefined}
              type="button"
            >
              <span aria-hidden className={`flex size-[14px] flex-none items-center justify-center rounded-r5 ${on ? 'bg-brand text-on-brand' : 'border-[1.5px] border-fg-muted'}`}>
                {on ? <Icon name="done" size={13} /> : null}
              </span>
              {item.name}
            </button>
          );
        })}
      </div>
    </div>
  );
}
