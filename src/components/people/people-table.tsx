'use client';

/** A lista de gente de Settings › People (etapa 8b). A conta master e a própria pessoa não têm menu. */

import { Chip, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, TableScroll } from '@/components/ui';
import { Menu, type MenuItemSpec } from '@/components/ui/menu';
import { pill } from '@/components/ui/pill';
import type { PersonAction } from '@/lib/people/labels';
import type { PersonRow, PeopleView } from '@/lib/people/people';

type Roles = PeopleView['roles'];

function actions(person: PersonRow, roles: Roles, youAreMaster: boolean): MenuItemSpec<PersonAction>[] {
  if (person.off) return [{ id: 'on', label: 'Turn on' }];
  return [
    ...roles.filter((role) => role.value !== person.role).map((role) => ({ id: role.value, label: `Make ${role.label.toLowerCase()}` })),
    { id: 'password', label: 'New password link' },
    ...(youAreMaster ? [{ id: 'master' as const, label: 'Hand over the master account' }] : []),
    { id: 'off', label: 'Turn off', danger: true },
  ];
}

/** Por que esta linha não tem menu. */
function fixedNote(person: PersonRow): string {
  if (person.master) return person.you ? 'To hand it over, use the menu of the other person' : 'Only its owner can hand it over';
  return 'Ask another admin';
}

export function PeopleTable({ people, seen, roles, youAreMaster, onAsk }: { readonly people: readonly PersonRow[]; readonly seen: Readonly<Record<string, string>>; readonly roles: Roles; readonly youAreMaster: boolean; readonly onAsk: (person: PersonRow, action: PersonAction) => void }) {
  return (
    <section className="rounded-surface bg-card p-[8px]">
      <TableScroll>
        <Table>
          <TableHead>
            <TableRow>
              <TableHeaderCell>Person</TableHeaderCell>
              <TableHeaderCell>Role</TableHeaderCell>
              <TableHeaderCell>Last seen</TableHeaderCell>
              <TableHeaderCell>Actions</TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {people.map((person) => (
              <TableRow key={person.id}>
                <TableCell>
                  <span className={`flex flex-col gap-[2px] ${person.off ? 'opacity-50' : ''}`}>
                    <span className="fs-12.5 font-semibold text-fg">
                      {person.name}
                      {person.you ? <span className="font-normal text-fg-tertiary"> (you)</span> : null}
                    </span>
                    <span className="fs-10.5 text-fg-tertiary">{person.email}</span>
                  </span>
                </TableCell>
                <TableCell>
                  <span className="flex flex-wrap gap-[6px]">
                    <Chip tone={person.role === 'ADMIN' ? 'brand' : 'neutral'}>{person.master ? 'Master' : person.roleLabel}</Chip>
                    {person.off ? <Chip tone="destructive">Off</Chip> : null}
                  </span>
                </TableCell>
                <TableCell>{seen[person.id]}</TableCell>
                <TableCell>
                  {person.editable ? <Menu items={actions(person, roles, youAreMaster)} label={`Change ${person.name}`} onAction={(action) => onAsk(person, action)} trigger="Change" triggerClassName={pill('paper', 'sm')} triggerLabel={`Change ${person.name}`} /> : <span className="fs-11 text-fg-muted">{fixedNote(person)}</span>}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableScroll>
    </section>
  );
}
