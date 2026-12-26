'use client';

/** Os três diálogos de Settings › People (etapa 8b): o convite, o "tem certeza?" e o link que acabou de nascer. */

import { useState } from 'react';

import { Field, FormError } from '@/components/auth/fields';
import { CopyField } from '@/components/machines/token-reveal';
import { Dialog } from '@/components/ui';
import { FIELD_LABEL } from '@/components/ui/classes';
import { PillButton } from '@/components/ui/pill';
import { Segmented } from '@/components/ui/segmented';
import { personDialog } from '@/lib/people/labels';
import type { PeopleView } from '@/lib/people/people';

import type { PeopleState, ShownLink } from './use-people';

const FORM = 'invite-person';

export function InviteDialog({ state, roles, mail }: { readonly state: PeopleState; readonly roles: PeopleView['roles']; readonly mail: boolean }) {
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<PeopleView['roles'][number]['value']>('ARTIST');
  return (
    <Dialog
      footer={
        <>
          <PillButton onClick={state.close} tone="quiet">
            Cancel
          </PillButton>
          <PillButton disabled={state.busy || email.trim() === ''} form={FORM} tone="filled" type="submit">
            {state.busy ? 'Inviting…' : mail ? 'Send invite' : 'Create invite'}
          </PillButton>
        </>
      }
      onClose={state.close}
      open
      size="sm"
      title="Invite a person"
    >
      <form
        className="flex flex-col gap-[14px]"
        id={FORM}
        onSubmit={(event) => {
          event.preventDefault();
          state.invite(email, role, name.trim() === '' ? null : name);
        }}
      >
        <Field autoComplete="off" autoFocus label="Email" onValue={setEmail} required type="email" value={email} />
        <Field autoComplete="off" label="Name" maxLength={80} onValue={setName} optional value={name} />
        <span className="flex flex-col gap-[6px]">
          <span className={FIELD_LABEL}>Role</span>
          <Segmented label="Role" onChange={setRole} options={roles} value={role} />
        </span>
        <FormError message={state.error} />
      </form>
    </Dialog>
  );
}

export function ConfirmDialog({ state }: { readonly state: PeopleState }) {
  if (state.asked === null) return null;
  const text = personDialog(state.asked.action, state.asked.person.name);
  return (
    <Dialog
      footer={
        <>
          <PillButton onClick={state.close} tone="quiet">
            Cancel
          </PillButton>
          <PillButton disabled={state.busy} onClick={state.confirm} tone={text.danger ? 'paperDanger' : 'filled'}>
            {state.busy ? 'Saving…' : text.button}
          </PillButton>
        </>
      }
      onClose={state.close}
      open
      size="sm"
      title={text.title}
    >
      <p className="m-0 fs-12 leading-[1.6] text-fg-secondary">{text.body}</p>
      <FormError message={state.error} />
    </Dialog>
  );
}

export function LinkDialog({ link, onClose }: { readonly link: ShownLink; readonly onClose: () => void }) {
  return (
    <Dialog
      footer={
        <PillButton onClick={onClose} tone="filled">
          Done
        </PillButton>
      }
      onClose={onClose}
      open
      title={link.kind === 'invite' ? 'Invite created' : 'Password link created'}
    >
      <div className="flex flex-col gap-[10px]">
        <p className="m-0 fs-12 leading-[1.6] text-fg">
          {link.emailed ? `The invite went to ${link.to}. You can also send this link yourself.` : `Send this link to ${link.to}, only to them: whoever opens it chooses the password.`} It is shown only once, and works once, for 7 days.
        </p>
        <CopyField label="Link" value={link.url} />
      </div>
    </Dialog>
  );
}
