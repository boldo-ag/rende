'use client';

/** A tela de Settings › People (etapa 8b): o cabeçalho com o "Invite a person", os convites, a lista e os diálogos. */

import { Icon } from '@/components/ui';
import { OVERLINE, PAGE_TITLE } from '@/components/ui/classes';
import { PillButton } from '@/components/ui/pill';
import type { PeopleView } from '@/lib/people/people';

import { InvitesList } from './invites-list';
import { ConfirmDialog, InviteDialog, LinkDialog } from './people-dialogs';
import { PeopleTable } from './people-table';
import { usePeople } from './use-people';

export function PeopleScreen({ view, seen }: { readonly view: PeopleView; /** "2 min ago" de cada pessoa, pronto do servidor. */ readonly seen: Readonly<Record<string, string>> }) {
  const state = usePeople();
  return (
    <div className="mx-auto flex w-full max-w-[1100px] flex-col gap-[20px] px-[16px] pb-[48px] pt-[16px] sm:px-[28px]">
      <header className="flex flex-wrap items-end gap-[16px]">
        <div className="flex min-w-0 flex-1 basis-[280px] flex-col gap-[8px]">
          <span className={OVERLINE}>Settings</span>
          <h1 className={PAGE_TITLE}>People</h1>
          <p className="m-0 max-w-[640px] fs-12.5 leading-[1.5] text-fg-secondary">Artists send jobs and take care of their own. Admins also take care of the machines, the renderers and the people. Only people you invite can come in.</p>
        </div>
        <PillButton onClick={state.openInvite} tone="filled">
          <Icon name="add" size={13} />
          Invite a person
        </PillButton>
      </header>
      {view.invites.length === 0 ? null : <InvitesList invites={view.invites} onCancel={state.cancel} onRenew={state.renew} />}
      <PeopleTable onAsk={state.ask} people={view.people} roles={view.roles} seen={seen} youAreMaster={view.youAreMaster} />
      {state.inviting ? <InviteDialog mail={view.mail} roles={view.roles} state={state} /> : null}
      <ConfirmDialog state={state} />
      {state.link === null ? null : <LinkDialog link={state.link} onClose={state.close} />}
    </div>
  );
}
