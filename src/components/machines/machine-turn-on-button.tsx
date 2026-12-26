'use client';

/**
 * "TURN ON" de uma máquina na nuvem desligada (16/10/2026, só admin): liga de novo com o mesmo nome, numa
 * VM nova (a nuvem não tem pausa: tudo se instala outra vez, ~5 a 10 min). O diálogo é o formulário da
 * nuvem (`CloudForm`) com a placa e o "Shut it down" da última vez já escolhidos; se a placa está em
 * falta, um aviso, e a mais parecida que a nuvem tem. Depois de ligar, a mesma janela mostra a subida
 * (`CloudProgressView`). O estado mora em `use-turn-on.ts`.
 *
 * `available`: o botão aparece (a máquina está desligada). O componente fica montado mesmo sem ele, para a
 * janela da subida não sumir quando a lista se atualiza e o botão sai.
 */

import { Dialog } from '@/components/ui';
import { HINT_LOOSE } from '@/components/ui/classes';
import { pill, PillButton } from '@/components/ui/pill';
import { formatUsd } from '@/lib/cloud/catalog';

import { CloudForm, CloudProviderPicker } from './cloud-form';
import { CloudProgressView } from './cloud-progress';
import { useTurnOn } from './use-turn-on';

const WARNING = 'm-0 rounded-r10 bg-caution-soft px-[12px] py-[10px] fs-11.5 leading-[1.5] text-caution';

export function MachineTurnOnButton(props: { readonly id: string; readonly name: string; readonly lastProduct: string | null; readonly lastProvider: string | null; readonly lastIdle: boolean; readonly lastRecipes: readonly string[]; readonly available: boolean }) {
  const turn = useTurnOn(props);
  const { options } = turn;
  const footer = turn.started ? (
    <>
      {turn.progress?.off === true || turn.progress?.ready === true || turn.progress?.shutdown != null ? null : (
        <button className={pill('paperDanger')} disabled={turn.busy} onClick={turn.cancel} type="button">
          Cancel and shut down
        </button>
      )}
      <PillButton className="ml-auto" onClick={turn.close} tone="filled">
        Close
      </PillButton>
    </>
  ) : (
    <>
      <PillButton onClick={turn.close} tone="quiet">
        Cancel
      </PillButton>
      <PillButton disabled={!turn.canStart} onClick={turn.turnOn} tone="filled">
        {turn.busy ? 'Turning on…' : turn.price === null ? 'Turn on' : `Turn on · ${formatUsd(turn.price)}/h`}
      </PillButton>
    </>
  );
  return (
    <>
      {props.available ? (
        <button className={pill('paper', 'xs')} onClick={turn.show} type="button">
          Turn on
        </button>
      ) : null}
      <Dialog footer={footer} onClose={turn.close} open={turn.open} size="md" title={!turn.started ? `Turn on ${props.name}` : turn.progress?.shutdown != null ? `Shutting down ${props.name}` : `Setting up ${props.name}`}>
        {turn.started ? (
          <CloudProgressView error={turn.progressError} progress={turn.progress} />
        ) : (
          <div className="flex flex-col gap-[14px]">
            <p className={`m-0 ${HINT_LOOSE}`}>A new VM: everything installs again, so it is ready in about 5 to 10 minutes.</p>
            {options === null ? null : <CloudProviderPicker loading={turn.loading} onProvider={turn.chooseProvider} options={options} />}
            {options === null ? (
              <p className={`m-0 ${HINT_LOOSE}`}>{turn.error ?? 'Asking the cloud what it has right now…'}</p>
            ) : options.unavailable !== null ? (
              <p className={WARNING}>{options.unavailable}</p>
            ) : (
              <>
                {turn.atLimit ? <p className={WARNING}>There are already {options.live} cloud machines on (the limit is {options.max}). Shut one down first.</p> : null}
                {turn.swapped === null ? null : (
                  <p className={WARNING} role="status">
                    {turn.swapped}
                  </p>
                )}
                {turn.product === '' ? <p className={WARNING}>None of these GPUs is free right now. Try again in a few minutes.</p> : null}
                <CloudForm idle={turn.idle} onIdle={turn.setIdle} onProduct={turn.setProduct} onRecipes={turn.setRecipes} options={options} product={turn.product} recipes={turn.recipes} />
              </>
            )}
            {turn.error === null || options === null ? null : (
              <p className="m-0 fs-11.5 text-destructive" role="alert">
                {turn.error}
              </p>
            )}
          </div>
        )}
      </Dialog>
    </>
  );
}
