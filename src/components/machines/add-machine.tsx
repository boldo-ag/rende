'use client';

/**
 * "ADD MACHINE" (só admin): o nome e o tipo; depois de criar, o token aparece UMA vez, com o botão
 * de copiar (`TokenReveal`). O estado mora em `use-add-machine.ts`.
 *
 * CLOUD (marco 11): o tipo "Cloud" troca o resto da janela pelo formulário da nuvem (`CloudForm`: a
 * placa, quantas, quando desligar, o custo), e o "Add machine · US$ 3,16/h" liga a VM na nuvem. A
 * janela vira o andamento da subida (`CloudProgressView`), com "Cancel and shut down" e "Close".
 */

import { Dialog, Icon } from '@/components/ui';
import { FIELD, FIELD_LABEL, HINT_LOOSE } from '@/components/ui/classes';
import { pill, PillButton } from '@/components/ui/pill';
import { Segmented } from '@/components/ui/segmented';
import { formatUsd } from '@/lib/cloud/catalog';

import { CloudForm, CloudProviderPicker } from './cloud-form';
import { CloudProgressView, useCloudProgress } from './cloud-progress';
import { TokenReveal } from './token-reveal';
import { useAddMachine, type MachineKindChoice } from './use-add-machine';

const KINDS = [
  { value: 'TOWER', label: 'Tower' },
  { value: 'CLOUD', label: 'Cloud' },
  { value: 'MAC', label: 'Mac' },
] as const satisfies ReadonlyArray<{ value: MachineKindChoice; label: string }>;

export function AddMachine() {
  const add = useAddMachine();
  const { progress, error: progressError } = useCloudProgress(add.setup?.vmId ?? null);
  const price = (() => {
    for (const model of add.cloud?.models ?? []) for (const size of model.sizes) if (size.product === add.product && size.cents !== null) return size.cents;
    return null;
  })();
  const cloudReady = add.kind !== 'CLOUD' || (add.cloud !== null && !add.loadingCloud && add.cloud.unavailable === null && !add.atLimit && price !== null);

  const footer =
    add.setup !== null ? (
      <>
        {progress?.off === true || progress?.ready === true || progress?.shutdown != null ? null : (
          <button className={pill('paperDanger')} disabled={add.busy} onClick={() => void add.cancelSetup()} type="button">
            Cancel and shut down
          </button>
        )}
        <PillButton className="ml-auto" onClick={add.close} tone="filled">
          Close
        </PillButton>
      </>
    ) : add.created === null ? (
      <>
        <PillButton onClick={add.close} tone="quiet">
          Cancel
        </PillButton>
        <PillButton disabled={add.busy || !cloudReady} onClick={() => void add.submit()} tone="filled">
          {add.busy ? 'Adding…' : add.kind === 'CLOUD' && price !== null ? `Add machine · ${formatUsd(price)}/h` : 'Add machine'}
        </PillButton>
      </>
    ) : (
      <PillButton onClick={add.close} tone="filled">
        Done
      </PillButton>
    );

  const title = add.setup !== null ? (progress?.shutdown != null ? `Shutting down ${add.setup.name}` : `Setting up ${add.setup.name}`) : add.created === null ? 'Add machine' : 'Machine token';

  return (
    <>
      <PillButton className="ml-auto" onClick={add.show} tone="filled">
        <Icon name="add" size={13} />
        Add machine
      </PillButton>
      <Dialog footer={footer} onClose={add.close} open={add.open} size={add.kind === 'CLOUD' ? 'md' : 'sm'} title={title}>
        {add.setup !== null ? (
          <CloudProgressView error={progressError} progress={progress} />
        ) : add.created === null ? (
          <form
            className="flex flex-col gap-[14px]"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              if (cloudReady) void add.submit();
            }}
          >
            <div className="flex flex-col gap-[6px]">
              <span className={FIELD_LABEL}>Kind</span>
              <Segmented label="Kind" onChange={add.setKind} options={KINDS} value={add.kind} />
            </div>
            <label className="flex flex-col gap-[6px]">
              <span className={FIELD_LABEL}>Name</span>
              <input autoFocus className={`${FIELD} h-[36px] fs-12`} maxLength={add.kind === 'CLOUD' ? 40 : 64} onChange={(event) => add.setName(event.currentTarget.value)} placeholder={add.kind === 'CLOUD' ? 'CLOUD-01' : 'TOWER-01'} spellCheck={false} value={add.name} />
            </label>
            {add.kind !== 'CLOUD' || add.cloud === null ? null : <CloudProviderPicker loading={add.loadingCloud} onProvider={add.chooseProvider} options={add.cloud} />}
            {add.kind !== 'CLOUD' ? null : add.cloud === null ? (
              <p className={`m-0 ${HINT_LOOSE}`}>{add.loadingCloud ? 'Asking the cloud what it has right now…' : 'Could not reach the cloud.'}</p>
            ) : add.cloud.unavailable !== null ? (
              <p className="m-0 rounded-r10 bg-caution-soft px-[12px] py-[10px] fs-11.5 leading-[1.5] text-caution">{add.cloud.unavailable}</p>
            ) : (
              <>
                {add.atLimit ? (
                  <p className="m-0 rounded-r10 bg-caution-soft px-[12px] py-[10px] fs-11.5 leading-[1.5] text-caution">
                    There are already {add.cloud.live} cloud machines on (the limit is {add.cloud.max}). Shut one down first.
                  </p>
                ) : null}
                <CloudForm idle={add.idle} onIdle={add.setIdle} onProduct={add.setProduct} onRecipes={add.setRecipes} options={add.cloud} product={add.product} recipes={add.recipes} />
              </>
            )}
            {add.error === null ? null : (
              <p className="m-0 fs-11.5 text-destructive" role="alert">
                {add.error}
              </p>
            )}
          </form>
        ) : (
          <TokenReveal name={add.created.name} token={add.created.token} />
        )}
      </Dialog>
    </>
  );
}
