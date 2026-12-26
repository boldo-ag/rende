/**
 * `/settings/renderers/[id]?version=2` — um renderizador (22/12/2026, etapa 7): o texto de uma versão no editor, com a
 * conferência; quem pode usar; o switch de cada máquina; o teste; e o "Export". Só admin. Tudo vem pronto de
 * `rendererScreen` (`src/lib/recipes/settings.ts`).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { MachineRecipeToggle } from '@/components/machines/machine-recipe-toggle';
import { RendererAccess } from '@/components/renderers/renderer-access';
import { RendererEditor } from '@/components/renderers/renderer-editor';
import { Chip, Icon } from '@/components/ui';
import { HINT_LOOSE, OVERLINE, PAGE_TITLE, SECTION_TITLE } from '@/components/ui/classes';
import { pill } from '@/components/ui/pill';
import { ACCESS_LABEL, ACCESS_TONE } from '@/lib/recipes/labels';
import { rendererScreen, testMachines } from '@/lib/recipes/settings';
import { requestCtx } from '@/lib/server/api';

type Props = { readonly params: Promise<{ id: string }>; readonly searchParams: Promise<{ version?: string | string[] }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: decodeURIComponent((await params).id) };
}

export default async function RendererPage({ params, searchParams }: Props) {
  const ctx = await requestCtx();
  const screen = await rendererScreen(ctx, { id: decodeURIComponent((await params).id), version: (await searchParams).version });
  if (screen === null) notFound();
  return (
    <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-[20px] px-[16px] pb-[48px] pt-[16px] sm:px-[28px]">
      <Link className="flex w-fit items-center gap-[6px] fs-11.5 text-fg-tertiary no-underline hover:text-fg" href="/settings/renderers">
        <Icon name="back" size={13} />
        Renderers
      </Link>
      <header className="flex flex-wrap items-end gap-[12px]">
        <div className="flex min-w-0 flex-col gap-[8px]">
          <span className={OVERLINE}>{screen.id}</span>
          <span className="flex flex-wrap items-center gap-[12px]">
            <h1 className={PAGE_TITLE}>{screen.name}</h1>
            <Chip dot size="md" tone={ACCESS_TONE[screen.access]}>
              {ACCESS_LABEL[screen.access]}
            </Chip>
          </span>
        </div>
        <a className={`${pill('paper')} ml-auto`} download href={`/api/recipes/${screen.id}/file?version=${screen.version}`}>
          <Icon name="download" size={13} />
          Export
        </a>
      </header>
      <RendererEditor
        heading={
          <>
            <h2 className={SECTION_TITLE}>Recipe</h2>
            <nav aria-label="Versions" className="flex flex-wrap gap-[4px]">
              {screen.versions.slice(0, 8).map((row) => (
                <Link
                  aria-current={row.version === screen.version ? 'true' : undefined}
                  className={`rounded-full px-[10px] py-[4px] fs-11 no-underline ${row.version === screen.version ? 'bg-raised font-semibold text-fg' : 'text-fg-tertiary hover:bg-ink-hover'}`}
                  href={`/settings/renderers/${screen.id}?version=${row.version}`}
                  key={row.version}
                  title={row.note}
                >
                  v{row.version}
                </Link>
              ))}
            </nav>
            <span className={HINT_LOOSE}>{screen.versions.find((row) => row.version === screen.version)?.note}</span>
          </>
        }
        initial={screen.yaml}
        key={`${screen.id}@${screen.version}`}
        machines={await testMachines(ctx)}
        tests={screen.tests}
      >
        <RendererAccess access={screen.access} id={screen.id} jobs={screen.jobs} name={screen.name} />
        <section className="flex flex-col gap-[12px] rounded-surface bg-card px-[20px] py-[18px]">
          <h2 className={SECTION_TITLE}>Machines</h2>
          {screen.machines.length === 0 ? <p className={`m-0 ${HINT_LOOSE}`}>No machine has it yet. When it is on, each agent looks for the program every 15 minutes and shows up here.</p> : null}
          <div className="flex max-h-[300px] flex-col gap-[12px] overflow-auto">
          {screen.machines.map((machine) => (
            <div className="flex items-center justify-between gap-[12px]" key={machine.id}>
              <Link className="min-w-0 truncate fs-12 text-fg no-underline hover:underline" href={`/machines/${encodeURIComponent(machine.name)}`}>
                {machine.name}
              </Link>
              <MachineRecipeToggle enabled={machine.enabled} id={machine.id} name={screen.name} recipeId={screen.id} seen={machine.seen} version={null} />
            </div>
          ))}
          </div>
        </section>
      </RendererEditor>
    </div>
  );
}
