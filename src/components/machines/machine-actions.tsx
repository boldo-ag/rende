'use client';

/**
 * O que se faz numa linha de máquina, cada um na sua coluna: os dois switches (marco 7: "Takes jobs"
 * e "Acme available"; desligar para os renders no fim do frame atual), o token novo (o antigo para
 * de valer; o novo aparece uma vez) e, para o admin, de quem é a máquina e quanto a empresa paga.
 */

import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { useFarm } from '@/components/farm-context';
import { Dialog, useToast } from '@/components/ui';
import { FIELD, FIELD_LABEL, HINT } from '@/components/ui/classes';
import { pill, PillButton } from '@/components/ui/pill';
import { Toggle } from '@/components/ui/toggle';
import { messageOf, newMachineToken, setMachineLessor, setMachineSwitch } from '@/lib/client/api';
import { companyFirst, companyName } from '@/lib/farm';

import { TokenReveal } from './token-reveal';

/** Roda a ação, atualiza a tela e mostra o erro num aviso. `busy` trava o controle enquanto isso. */
function useMachineAction(): { readonly busy: boolean; act(work: () => Promise<unknown>): Promise<void> } {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  async function act(work: () => Promise<unknown>): Promise<void> {
    setBusy(true);
    try {
      await work();
      router.refresh();
    } catch (caught) {
      toast.show({ message: messageOf(caught), tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  return { busy, act };
}


/** Um switch da máquina. Desligado sem poder virar (`allowed`), ele só mostra o estado. */
export function MachineSwitch({ id, name, which, on, allowed }: { readonly id: string; readonly name: string; readonly which: 'takesJobs' | 'companyAvailable'; readonly on: boolean; readonly allowed: boolean }) {
  const { busy, act } = useMachineAction();
  return <Toggle ariaLabel={which === 'takesJobs' ? `${name} takes jobs` : `${name} available to the company`} disabled={busy || !allowed} on={on} onChange={(value) => void act(() => setMachineSwitch(id, which, value))} />;
}

/** O "New token" da coluna das ações, com o token novo num diálogo. */
export function MachineTokenButton({ id, name }: { readonly id: string; readonly name: string }) {
  const { busy, act } = useMachineAction();
  const [token, setToken] = useState<string | null>(null);

  return (
    <>
      <button className={pill('paper', 'xs')} disabled={busy} onClick={() => void act(async () => setToken((await newMachineToken(id)).token))} type="button">
        New token
      </button>
      <Dialog
        footer={
          <PillButton onClick={() => setToken(null)} tone="filled">
            Done
          </PillButton>
        }
        onClose={() => setToken(null)}
        open={token !== null}
        size="sm"
        title="New machine token"
      >
        {token === null ? null : <TokenReveal name={name} token={token} />}
      </Dialog>
    </>
  );
}

const INPUT = `${FIELD} h-[36px] fs-12`;

/** R$ 2.160 por 2 placas no mês cheio (720 h). */
const SUGGESTED_RATE = '1.5';

/** O admin diz de quem é a máquina (nenhum: da empresa) e quanto a empresa paga por placa por hora. */
export function MachineLessorButton({
  id,
  name,
  ownerId,
  rate,
  people,
}: {
  readonly id: string;
  readonly name: string;
  readonly ownerId: string | null;
  readonly rate: number | null;
  readonly people: readonly { readonly id: string; readonly name: string }[];
}) {
  const farm = useFarm();
  const { busy, act } = useMachineAction();
  const [open, setOpen] = useState(false);
  const [owner, setOwner] = useState(ownerId ?? '');
  const [value, setValue] = useState(rate === null ? '' : String(rate));

  function show(): void {
    setOwner(ownerId ?? '');
    setValue(rate === null ? '' : String(rate));
    setOpen(true);
  }

  const parsed = value.trim() === '' ? null : Number(value.replace(',', '.'));
  const valid = parsed === null || (Number.isFinite(parsed) && parsed >= 0);

  return (
    <>
      <button className={pill('paper', 'xs')} disabled={busy} onClick={show} type="button">
        Lessor
      </button>
      <Dialog
        footer={
          <>
            <PillButton onClick={() => setOpen(false)} tone="quiet">
              Cancel
            </PillButton>
            <PillButton
              disabled={busy || !valid}
              onClick={() =>
                void act(async () => {
                  await setMachineLessor(id, owner === '' ? null : owner, owner === '' ? null : parsed);
                  setOpen(false);
                })
              }
              tone="filled"
            >
              Save
            </PillButton>
          </>
        }
        onClose={() => setOpen(false)}
        open={open}
        size="sm"
        title={`Who rents ${name}`}
      >
        <div className="flex flex-col gap-[14px]">
          <label className="flex flex-col gap-[6px]">
            <span className={FIELD_LABEL}>Lessor</span>
            <select className={INPUT} onChange={(event) => setOwner(event.currentTarget.value)} value={owner}>
              <option value="">Nobody: it belongs to {companyName(farm)}</option>
              {people.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-[6px]">
            <span className={FIELD_LABEL}>R$ per GPU per hour</span>
            <input className={INPUT} disabled={owner === ''} inputMode="decimal" onChange={(event) => setValue(event.currentTarget.value)} placeholder={SUGGESTED_RATE} value={owner === '' ? '' : value} />
            <span className={HINT}>{companyFirst(farm)} pays only for GPU hours rendering its jobs. R$ 2,160 a month for 2 GPUs, all day, is {SUGGESTED_RATE}.</span>
          </label>
        </div>
      </Dialog>
    </>
  );
}
