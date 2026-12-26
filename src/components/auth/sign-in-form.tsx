'use client';

/** Email e senha, na porta (etapa 8b). `to`: para onde ir depois, já conferido pelo servidor (`safeReturn`). */

import { useState } from 'react';

import { PillButton } from '@/components/ui/pill';

import { Field, FormError } from './fields';
import { useDoor } from './use-door';

export function SignInForm({ to }: { readonly to: string }) {
  const door = useDoor('sign-in', to);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  return (
    <form
      className="flex flex-col gap-[14px]"
      onSubmit={(event) => {
        event.preventDefault();
        door.submit({ email, password });
      }}
    >
      <Field autoComplete="username" autoFocus label="Email" onValue={setEmail} required type="email" value={email} />
      <Field autoComplete="current-password" label="Password" onValue={setPassword} required type="password" value={password} />
      <FormError message={door.error} />
      <PillButton className="w-full" disabled={door.busy} size="lg" tone="filled" type="submit">
        {door.busy ? 'Signing in…' : 'Sign in'}
      </PillButton>
    </form>
  );
}
