'use client';

/** O Setup da primeira vez (etapa 8b, como o do WordPress): a empresa e a conta master. Quem termina já entra. */

import { useState } from 'react';

import { PillButton } from '@/components/ui/pill';

import { EMPTY_PASSWORD, Field, FormError, NewPasswordFields, passwordReady } from './fields';
import { useDoor } from './use-door';

export function SetupForm({ code, company: fixed }: { readonly code: string; /** O nome que o `.env` já diz, ou `null`. */ readonly company: string | null }) {
  const door = useDoor('setup', '/welcome');
  const [company, setCompany] = useState(fixed ?? '');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState(EMPTY_PASSWORD);
  const about = [company, name, email];
  return (
    <form
      className="flex flex-col gap-[14px]"
      onSubmit={(event) => {
        event.preventDefault();
        door.submit({ code, company, name, email, password: password.password });
      }}
    >
      {fixed === null ? <Field autoComplete="organization" autoFocus hint="It shows on the screens and in the emails." label="Company" maxLength={60} onValue={setCompany} optional value={company} /> : null}
      <Field autoComplete="name" label="Your name" maxLength={80} onValue={setName} required value={name} />
      <Field autoComplete="username" label="Your email" onValue={setEmail} required type="email" value={email} />
      <NewPasswordFields about={about} onChange={setPassword} value={password} />
      <FormError message={door.error} />
      <PillButton className="w-full" disabled={door.busy || !passwordReady(password, about)} size="lg" tone="filled" type="submit">
        {door.busy ? 'Creating…' : 'Create the master account'}
      </PillButton>
    </form>
  );
}
