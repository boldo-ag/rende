'use client';

/** O estado de Settings › People (etapa 8b): a ação à espera do "sim", o convite aberto e o link que acabou de nascer. */

import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { useToast } from '@/components/ui';
import { cancelInvite, changePerson, givePasswordLink, handOverMaster, invitePerson, messageOf } from '@/lib/client/api';
import type { PersonAction } from '@/lib/people/labels';
import type { GivenLink, InviteRow, PersonRow } from '@/lib/people/people';

export interface ShownLink extends GivenLink {
  readonly kind: 'invite' | 'password';
  readonly to: string;
}

export function usePeople() {
  const router = useRouter();
  const toast = useToast();
  const [inviting, setInviting] = useState(false);
  const [asked, setAsked] = useState<{ readonly person: PersonRow; readonly action: PersonAction } | null>(null);
  const [link, setLink] = useState<ShownLink | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(work: () => Promise<unknown>): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await work();
      router.refresh();
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(false);
    }
  }

  const invite = (email: string, role: string, name: string | null) =>
    run(async () => {
      const given = await invitePerson({ email, role, name });
      setInviting(false);
      setLink({ ...given, kind: 'invite', to: email });
    });

  const confirm = () =>
    run(async () => {
      if (asked === null) return;
      const { person, action } = asked;
      if (action === 'password') setLink({ ...(await givePasswordLink(person.id)), kind: 'password', to: person.email });
      else if (action === 'master') await handOverMaster(person.id);
      else await changePerson(person.id, action === 'on' || action === 'off' ? { off: action === 'off' } : { role: action });
      setAsked(null);
    });

  /** Os botões da lista de convites não têm diálogo: a falha vira aviso no canto. */
  const quick = async (work: () => Promise<unknown>): Promise<void> => {
    try {
      await work();
      router.refresh();
    } catch (caught) {
      toast.show({ message: messageOf(caught), tone: 'error' });
    }
  };

  return {
    inviting,
    asked,
    link,
    busy,
    error,
    openInvite: () => setInviting(true),
    ask: (person: PersonRow, action: PersonAction) => setAsked({ person, action }),
    close: () => {
      setInviting(false);
      setAsked(null);
      setLink(null);
      setError(null);
    },
    invite: (email: string, role: string, name: string | null) => void invite(email, role, name),
    confirm: () => void confirm(),
    renew: (row: InviteRow) => void quick(async () => setLink({ ...(await invitePerson({ email: row.email, role: row.role, name: row.name })), kind: 'invite', to: row.email })),
    cancel: (row: InviteRow) => void quick(() => cancelInvite(row.id)),
  };
}

export type PeopleState = ReturnType<typeof usePeople>;
