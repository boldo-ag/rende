'use client';

/** "Forgot your password?" (etapa 8b): a tela diz o mesmo para email que existe e que não existe. */

import { useState } from 'react';

import { PillButton } from '@/components/ui/pill';
import { askNewPassword, messageOf } from '@/lib/client/api';

import { Field, FormError } from './fields';

export function ForgotForm() {
  const [email, setEmail] = useState('');
  const [state, setState] = useState<'idle' | 'busy' | 'sent'>('idle');
  const [error, setError] = useState<string | null>(null);

  async function send(): Promise<void> {
    setState('busy');
    setError(null);
    try {
      await askNewPassword(email);
      setState('sent');
    } catch (caught) {
      setError(messageOf(caught));
      setState('idle');
    }
  }

  if (state === 'sent') {
    return (
      <p className="m-0 rounded-r12 bg-brand-soft px-[14px] py-[10px] fs-12 leading-[1.5] text-brand-text" role="status">
        If {email} has an account here, a link is on its way. It works for 1 hour.
      </p>
    );
  }
  return (
    <form
      className="flex flex-col gap-[14px]"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <Field autoComplete="username" autoFocus label="Email" onValue={setEmail} required type="email" value={email} />
      <FormError message={error} />
      <PillButton className="w-full" disabled={state === 'busy'} size="lg" tone="filled" type="submit">
        {state === 'busy' ? 'Sending…' : 'Send me a link'}
      </PillButton>
    </form>
  );
}
