'use client';

/** "Change password" (etapa 8b): a de agora e a nova. As outras sessões e os tokens do Claude caem. */

import { useState } from 'react';

import { PillButton } from '@/components/ui/pill';

import { EMPTY_PASSWORD, Field, FormError, NewPasswordFields, passwordReady } from './fields';
import { useDoor } from './use-door';

export function ChangePasswordForm({ email, name }: { readonly email: string; readonly name: string }) {
  const door = useDoor('password', '/settings/password?changed=1');
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState(EMPTY_PASSWORD);
  const about = [email, name];
  return (
    <form
      className="flex max-w-[420px] flex-col gap-[14px]"
      onSubmit={(event) => {
        event.preventDefault();
        door.submit({ current, password: password.password });
      }}
    >
      <input autoComplete="username" hidden readOnly type="email" value={email} />
      <Field autoComplete="current-password" label="Current password" onValue={setCurrent} required type="password" value={current} />
      <NewPasswordFields about={about} label="New password" onChange={setPassword} value={password} />
      <FormError message={door.error} />
      <span>
        <PillButton disabled={door.busy || current === '' || !passwordReady(password, about)} tone="filled" type="submit">
          {door.busy ? 'Saving…' : 'Change password'}
        </PillButton>
      </span>
    </form>
  );
}
