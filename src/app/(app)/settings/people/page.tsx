/**
 * `/settings/people` — as pessoas da farm no login próprio (etapa 8b), só do admin: convidar, mudar o papel, desligar,
 * dar uma senha nova e passar a conta master. Tudo vem pronto de `src/lib/people/people.ts`.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { PeopleScreen } from '@/components/people/people-screen';
import { ago } from '@/lib/jobs/labels';
import { peopleView } from '@/lib/people/people';
import { requestCtx } from '@/lib/server/api';

export const metadata: Metadata = { title: 'People' };

export default async function PeoplePage() {
  const ctx = await requestCtx();
  const view = await peopleView(ctx);
  if (view === null) notFound();
  const seen = Object.fromEntries(view.people.map((person) => [person.id, person.lastSeen === null ? 'Signed out' : ago(person.lastSeen, ctx.now)]));
  return <PeopleScreen seen={seen} view={view} />;
}
