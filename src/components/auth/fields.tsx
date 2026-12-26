'use client';

/** Os campos das telas do login próprio (etapa 8b): o de texto, a senha nova (duas vezes, com a força dela) e o erro. */

import type { InputHTMLAttributes, ReactNode } from 'react';

import { FIELD, FIELD_LABEL, HINT_LOOSE, OPTIONAL } from '@/components/ui/classes';
import { PASSWORD_MIN, passwordProblem, passwordStrength, type Strength } from '@/lib/auth/password-strength';

export function Field({ label, optional = false, hint, onValue, ...input }: { readonly label: string; readonly optional?: boolean; readonly hint?: ReactNode; readonly onValue: (value: string) => void } & Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange'>) {
  return (
    <label className="flex flex-col gap-[6px]">
      <span className={FIELD_LABEL}>
        {label}
        {optional ? <span className={OPTIONAL}> optional</span> : null}
      </span>
      <input {...input} className={`${FIELD} h-[38px] fs-12.5`} onChange={(event) => onValue(event.currentTarget.value)} />
      {hint === undefined ? null : <span className={HINT_LOOSE}>{hint}</span>}
    </label>
  );
}

const LEVEL: Readonly<Record<Strength, { readonly label: string; readonly bar: string }>> = {
  weak: { label: 'Weak', bar: 'w-1/3 bg-destructive' },
  fair: { label: 'Good', bar: 'w-2/3 bg-caution-solid' },
  strong: { label: 'Strong', bar: 'w-full bg-positive' },
};

export interface NewPassword {
  readonly password: string;
  readonly again: string;
}

export const EMPTY_PASSWORD: NewPassword = { password: '', again: '' };

/** A senha nova está pronta para mandar? */
export function passwordReady(value: NewPassword, about: readonly string[]): boolean {
  return passwordProblem(value.password, about) === null && value.password === value.again;
}

export function NewPasswordFields({ value, onChange, about, label = 'Password' }: { readonly value: NewPassword; readonly onChange: (value: NewPassword) => void; readonly about: readonly string[]; readonly label?: string }) {
  const level = LEVEL[passwordStrength(value.password, about)];
  const hint = value.password === '' ? `At least ${PASSWORD_MIN} characters. A few words together work well.` : (passwordProblem(value.password, about) ?? level.label);
  return (
    <>
      <Field autoComplete="new-password" hint={hint} label={label} onValue={(password) => onChange({ ...value, password })} required type="password" value={value.password} />
      <span aria-hidden className="-mt-[8px] h-[4px] overflow-hidden rounded-full bg-sunken">
        <span className={`block h-full rounded-full transition-all duration-150 ${value.password === '' ? 'w-0' : level.bar}`} />
      </span>
      <Field autoComplete="new-password" hint={value.again !== '' && value.again !== value.password ? 'The two are not the same yet.' : undefined} label={`${label}, again`} onValue={(again) => onChange({ ...value, again })} required type="password" value={value.again} />
    </>
  );
}

export function FormError({ message }: { readonly message: string | null }) {
  return message === null ? null : (
    <p className="m-0 fs-11.5 leading-[1.45] text-destructive" role="alert">
      {message}
    </p>
  );
}
