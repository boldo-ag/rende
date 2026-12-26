/**
 * `/signin` — a porta: email e senha (`src/lib/auth/local.ts`), ou o Setup quando ainda não existe ninguém. O `callbackUrl`
 * que o `src/proxy.ts` põe diz para onde voltar, e só vale um caminho do próprio Rende.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';

import { SignInForm } from '@/components/auth/sign-in-form';
import { EntryCard } from '@/components/entry-card';
import { needsSetup } from '@/lib/auth/local';
import { doorCtx } from '@/lib/auth/local-http';
import { safeReturn } from '@/lib/auth/sign-in-back';
import { farmLine, farmOf, loadCompany } from '@/lib/farm';

export const metadata: Metadata = {
  title: 'Sign in',
  description: 'Sign in to Boldo Rende.',
  robots: { index: false, follow: false },
};

type SignInSearchParams = Promise<{ callbackUrl?: string | string[] }>;

export default async function SignInPage({ searchParams }: { readonly searchParams: SignInSearchParams }) {
  const { callbackUrl } = await searchParams;
  const ctx = doorCtx();
  if (await needsSetup(ctx)) redirect('/setup');
  await loadCompany(ctx.db);
  return (
    <EntryCard footer={farmLine(farmOf())} message="Send jobs and follow the farm." title="Sign in to Boldo Rende">
      <SignInForm to={safeReturn(typeof callbackUrl === 'string' ? callbackUrl : undefined)} />
      <Link className="self-center fs-11.5 text-fg-tertiary no-underline hover:text-fg" href="/signin/forgot">
        Forgot your password?
      </Link>
    </EntryCard>
  );
}
