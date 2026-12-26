/**
 * `/signin/forgot` — "Forgot your password?" do login próprio (etapa 8b). Com email configurado, a pessoa pede o link;
 * sem, a tela diz a quem pedir. Com a Conta, 404: a senha é de lá.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { ForgotForm } from '@/components/auth/forgot-form';
import { EntryCard } from '@/components/entry-card';
import { doorCtx } from '@/lib/auth/local-http';
import { loginMode } from '@/lib/auth/mode';
import { farmLine, farmOf, loadCompany } from '@/lib/farm';
import { canSendMail } from '@/lib/people/mail';

export const metadata: Metadata = { title: 'New password', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

export default async function ForgotPage() {
  if (loginMode() !== 'password') notFound();
  await loadCompany(doorCtx().db);
  const mail = canSendMail();
  return (
    <EntryCard footer={farmLine(farmOf())} message={mail ? 'Type your email, and a link to choose a new one arrives there.' : 'This server does not send emails. Ask a Rende admin for a password link: it is in Settings, People.'} title="Forgot your password?">
      {mail ? <ForgotForm /> : null}
      <Link className="self-center fs-11.5 text-fg-tertiary no-underline hover:text-fg" href="/signin">
        Back to sign in
      </Link>
    </EntryCard>
  );
}
