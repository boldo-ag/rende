/**
 * O RESUMO DO PROBE no job: a resolução, os frames da cena e as texturas faltando. Desde o probe v3
 * (marco 4), cada textura diz o dono e o tipo do material: a que está num material padrão do C4D em
 * uso bloqueia (o Commandline aborta o render), em vermelho; a do Redshift só avisa, em laranja.
 * Chega pronto de `summarizeProbe` (`src/lib/jobs/probe.ts`).
 */

import { Icon } from '@/components/ui';
import { OVERLINE } from '@/components/ui/classes';
import { missingTextureNote, type ProbeSummary as Summary } from '@/lib/jobs/probe';

function Fact({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div className="flex flex-col gap-[3px]">
      <dt className={OVERLINE}>{label}</dt>
      <dd className="m-0 fs-12.5 tabular-nums text-fg">{value}</dd>
    </div>
  );
}

export function ProbeSummary({ probe }: { readonly probe: Summary }) {
  const missing = probe.missing ?? 0;
  const inUse = probe.missingInUse === null ? '' : ` (${probe.missingInUse} in use)`;
  // O probe v2 (sem o dono) só tem os nomes.
  const legacy = probe.missingTextures.length === 0 && probe.missingFiles.length > 0;
  return (
    <div className="flex flex-col gap-[12px]">
      <dl className="m-0 flex flex-wrap gap-x-[28px] gap-y-[10px]">
        <Fact label="Resolution" value={probe.resolution ?? '—'} />
        <Fact label="Scene frames" value={probe.sceneFrames ?? '—'} />
        <Fact label="Missing textures" value={probe.missing === null ? '—' : `${missing}${inUse}`} />
        {probe.c4dVersion === null ? null : <Fact label="Read with C4D" value={probe.c4dVersion} />}
      </dl>
      {probe.blocked === null ? null : (
        <p className="m-0 flex items-start gap-[6px] fs-11 leading-[1.45] text-destructive">
          <Icon className="mt-[1px]" name="blocked" size="sm" />
          <span>{probe.blocked}</span>
        </p>
      )}
      <ul className="m-0 flex list-none flex-col gap-[4px] p-0">
        {probe.missingTextures.map((texture) => (
          <li className={`flex items-start gap-[6px] fs-11 leading-[1.45] ${texture.blocks ? 'text-destructive' : 'text-caution'}`} key={`${texture.owner ?? ''}/${texture.file}`}>
            <Icon className="mt-[1px]" name={texture.blocks ? 'blocked' : 'warning'} size="sm" />
            <span>{missingTextureNote(texture)}</span>
          </li>
        ))}
      </ul>
      {legacy ? (
        <p className="m-0 flex items-start gap-[6px] fs-11 leading-[1.45] text-caution">
          <Icon className="mt-[1px]" name="warning" size="sm" />
          <span>Missing: {probe.missingFiles.join(', ')}.</span>
        </p>
      ) : null}
    </div>
  );
}
