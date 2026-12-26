/**
 * O QUE O PROBE LEU DA CENA, na tela de envio: esperando uma máquina, lendo, falhou, ou o resumo —
 * a resolução, os frames, os takes, a versão do C4D e as texturas faltando. A textura que bloqueia
 * (material padrão do C4D, em uso) vem em vermelho, com a frase do bloqueio; a do Redshift, em
 * laranja, só como aviso. Tudo chega pronto de `getJobDraft` (`src/lib/jobs/draft.ts`).
 */

import { Icon } from '@/components/ui';
import { HINT_LOOSE, OVERLINE, SECTION_TITLE } from '@/components/ui/classes';
import type { DraftView } from '@/lib/jobs/draft';
import { missingTextureNote } from '@/lib/jobs/probe';

const WAITING: Readonly<Record<'waiting' | 'reading', string>> = {
  waiting: 'Waiting for a machine to read the scene…',
  reading: 'A machine is reading the scene…',
};

function Fact({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div className="flex flex-col gap-[3px]">
      <dt className={OVERLINE}>{label}</dt>
      <dd className="m-0 fs-12.5 tabular-nums text-fg">{value}</dd>
    </div>
  );
}

export function SceneReport({ draft }: { readonly draft: DraftView | null }) {
  return (
    <section className="flex flex-col gap-[14px] rounded-surface bg-card px-[20px] py-[18px]" data-testid="scene-report">
      <h2 className={SECTION_TITLE}>Scene</h2>
      {draft === null ? <p className={`m-0 ${HINT_LOOSE}`}>The scene is read on a farm machine as soon as the upload ends.</p> : null}
      {draft !== null && (draft.probe === 'waiting' || draft.probe === 'reading') ? <p className={`m-0 ${HINT_LOOSE}`}>{WAITING[draft.probe]}</p> : null}
      {draft?.probe === 'failed' ? <p className="m-0 fs-11.5 text-destructive">{`Couldn't read the scene${draft.probeError === null ? '.' : `: ${draft.probeError}`}`}</p> : null}
      {draft?.probe === 'done' ? (
        <dl className="m-0 flex flex-wrap gap-x-[28px] gap-y-[10px]">
          <Fact label="Resolution" value={draft.resolution ?? '—'} />
          <Fact label="Scene frames" value={draft.sceneFrames ?? '—'} />
          <Fact label="Takes" value={String(draft.takes.length)} />
          {draft.c4dVersion === null ? null : <Fact label="Read with C4D" value={draft.c4dVersion} />}
        </dl>
      ) : null}
      {draft?.blocked == null ? null : (
        <p className="m-0 flex items-start gap-[8px] rounded-r14 bg-destructive-soft px-[12px] py-[10px] fs-11.5 leading-[1.45] text-destructive" data-testid="scene-blocked" role="alert">
          <Icon className="mt-[1px]" name="blocked" size="sm" />
          <span>{draft.blocked}</span>
        </p>
      )}
      {draft === null || draft.missingTextures.length === 0 ? null : (
        <ul className="m-0 flex list-none flex-col gap-[6px] p-0">
          {draft.missingTextures.map((texture) => (
            <li className={`flex items-start gap-[6px] fs-11 leading-[1.45] ${texture.blocks ? 'text-destructive' : 'text-caution'}`} key={`${texture.owner ?? ''}/${texture.file}`}>
              <Icon className="mt-[1px]" name={texture.blocks ? 'blocked' : 'warning'} size="sm" />
              <span>{missingTextureNote(texture)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
