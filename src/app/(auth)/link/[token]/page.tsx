/** `/link/<código>` — o convite e a senha nova do login próprio (etapa 8b, `src/lib/auth/local.ts`). O link vale uma vez. */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { LinkForm } from '@/components/auth/link-form';
import { EntryCard } from '@/components/entry-card';
import { PillLink } from '@/components/ui/pill';
import { linkView } from '@/lib/auth/local';
import { doorCtx } from '@/lib/auth/local-http';
import { loginMode } from '@/lib/auth/mode';
import { farmLine, farmOf, loadCompany } from '@/lib/farm';

export const metadata: Metadata = { title: 'Choose your password', robots: { index: false, follow: false }, referrer: 'no-referrer' };
export const dynamic = 'force-dynamic';

export default async function LinkPage({ params }: { readonly params: Promise<{ token: string }> }) {
  if (loginMode() !== 'password') notFound();
  const ctx = doorCtx();
  await loadCompany(ctx.db);
  const { token } = await params;
  const view = await linkView(ctx, token);
  const footer = farmLine(farmOf());
  if (view === null) {
    return (
      <EntryCard footer={footer} message="It was already used, or it expired. Ask a Rende admin for a new one." title="This link is not valid anymore">
        <PillLink className="w-full" href="/signin" size="lg" tone="filled">
          Go to sign in
        </PillLink>
      </EntryCard>
    );
  }
  return (
    <EntryCard footer={footer} message={view.invite ? 'You are invited. Choose a password to come in.' : 'After you save it, your other sessions are signed out.'} title={view.invite ? 'Join Rende' : 'Choose a new password'}>
      <LinkForm email={view.email} invite={view.invite} name={view.name} token={token} />
    </EntryCard>
  );
}
