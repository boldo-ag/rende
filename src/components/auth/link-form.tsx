'use client';

/** A página de um convite ou de uma senha nova (etapa 8b): a pessoa escolhe a senha e já entra. */

import { useState } from 'react';

import { PillButton } from '@/components/ui/pill';

import { EMPTY_PASSWORD, Field, FormError, NewPasswordFields, passwordReady } from './fields';
import { useDoor } from './use-door';

export function LinkForm({ token, invite, email, name: known }: { readonly token: string; readonly invite: boolean; readonly email: string; readonly name: string }) {
  const door = useDoor('accept', '/jobs');
  const [name, setName] = useState(known);
  const [password, setPassword] = useState(EMPTY_PASSWORD);
  const about = [email, name];
  return (
    <form
      className="flex flex-col gap-[14px]"
      onSubmit={(event) => {
        event.preventDefault();
        door.submit({ token, password: password.password, ...(invite ? { name } : {}) });
      }}
    >
      {/* O email à vista e no campo certo: é por ele que o gerenciador de senhas guarda. */}
      <Field autoComplete="username" label="Email" onValue={() => undefined} readOnly type="email" value={email} />
      {invite ? <Field autoComplete="name" label="Your name" maxLength={80} onValue={setName} required value={name} /> : null}
      <NewPasswordFields about={about} label={invite ? 'Password' : 'New password'} onChange={setPassword} value={password} />
      <FormError message={door.error} />
      <PillButton className="w-full" disabled={door.busy || !passwordReady(password, about)} size="lg" tone="filled" type="submit">
        {door.busy ? 'Saving…' : invite ? 'Join Rende' : 'Save and sign in'}
      </PillButton>
    </form>
  );
}
