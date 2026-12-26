'use client';

/**
 * "Buying a tower": o preço digitado ÷ o gasto do mês na nuvem = em quantos meses a torre se paga, no ritmo
 * deste mês. Só na tela: nada é guardado.
 */

import { useId, useState } from 'react';

import { FIELD, FIELD_LABEL, HINT } from '@/components/ui/classes';

const BRL = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });
const ONE = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** `45.000`, `45000`, `45.000,00` → 45000. */
function parseBrl(text: string): number | null {
  const clean = text.replace(/[^\d,]/gu, '').replace(',', '.');
  const value = Number(clean);
  return clean === '' || !Number.isFinite(value) || value <= 0 ? null : value;
}

export function TowerPayback({ monthlyCloudBrl }: { readonly monthlyCloudBrl: number }) {
  const id = useId();
  const [text, setText] = useState('');
  const price = parseBrl(text);
  const months = price === null || monthlyCloudBrl <= 0 ? null : price / monthlyCloudBrl;
  return (
    <div className="flex flex-col gap-[8px] rounded-surface bg-card p-[18px]">
      <label className={FIELD_LABEL} htmlFor={id}>
        Buying a tower
      </label>
      <input className={`${FIELD} h-[36px] fs-12`} id={id} inputMode="decimal" onChange={(event) => setText(event.target.value)} placeholder="Tower price, R$" value={text} />
      <span className="fs-12">
        {months === null ? (
          monthlyCloudBrl <= 0 ? (
            'No cloud spend this month to compare.'
          ) : (
            'Type the price to see how fast it pays for itself.'
          )
        ) : (
          <>
            Pays for itself in <strong>{ONE.format(months)} months</strong> at this month&apos;s cloud pace (R$ {BRL.format(monthlyCloudBrl)}).
          </>
        )}
      </span>
      <span className={HINT}>Only the cloud it replaces: power and the artists&apos; machines are not counted.</span>
    </div>
  );
}
