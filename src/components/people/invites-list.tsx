'use client';

/** Os convites que ainda esperam, em Settings › People (etapa 8b). O link não aparece de novo: o "New link" faz outro. */

import { Chip } from '@/components/ui';
import { SECTION_TITLE } from '@/components/ui/classes';
import { PillButton } from '@/components/ui/pill';
import type { InviteRow } from '@/lib/people/people';

export function InvitesList({ invites, onRenew, onCancel }: { readonly invites: readonly InviteRow[]; readonly onRenew: (row: InviteRow) => void; readonly onCancel: (row: InviteRow) => void }) {
  return (
    <section className="flex flex-col gap-[12px] rounded-surface bg-card px-[20px] py-[18px]">
      <h2 className={SECTION_TITLE}>Waiting to come in</h2>
      <ul className="m-0 flex list-none flex-col gap-[6px] p-0">
        {invites.map((row) => (
          <li className="flex flex-wrap items-center gap-x-[12px] gap-y-[6px] rounded-r10 bg-sunken px-[12px] py-[8px]" key={row.id}>
            <span className="min-w-0 flex-1 truncate fs-12 font-semibold text-fg">{row.email}</span>
            <Chip tone={row.expired ? 'caution' : 'neutral'}>{row.expired ? 'Expired' : row.roleLabel}</Chip>
            <PillButton onClick={() => onRenew(row)} size="xs">
              New link
            </PillButton>
            <PillButton onClick={() => onCancel(row)} size="xs" tone="paperDanger">
              Cancel invite
            </PillButton>
          </li>
        ))}
      </ul>
    </section>
  );
}
