/**
 * `/setup?code=…` — o Setup da primeira vez (etapa 8b de notas internas), como o do WordPress: o nome da
 * empresa e a conta master. Existe só enquanto ninguém entrou neste Rende; depois, 404.
 *
 * O CÓDIGO é a diferença para o WordPress, onde quem abre primeiro vira o dono: um servidor novo na internet é achado
 * por robôs em minutos. Quem tem o terminal do servidor tem o código (`worker/cli/access-link.ts`).
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { SetupForm } from '@/components/auth/setup-form';
import { EntryCard } from '@/components/entry-card';
import { needsSetup, setupCodeWorks } from '@/lib/auth/local';
import { doorCtx } from '@/lib/auth/local-http';
import { loginMode } from '@/lib/auth/mode';
import { farmOf } from '@/lib/farm';

export const metadata: Metadata = { title: 'Set up Rende', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

const COMMAND = 'sudo rende link';

export default async function SetupPage({ searchParams }: { readonly searchParams: Promise<{ code?: string | string[] }> }) {
  const ctx = doorCtx();
  if (loginMode() !== 'password' || !(await needsSetup(ctx))) notFound();
  const { code } = await searchParams;
  if (typeof code !== 'string' || !(await setupCodeWorks(ctx, code))) {
    return (
      <EntryCard footer="Only someone with access to the server can create the first account." message={`${code === undefined ? 'This Rende is new, and has no accounts yet.' : 'This setup link is not valid anymore.'} To get the setup link, run this on the server:`} title="Set up Rende">
        <code className="block select-all whitespace-pre-wrap break-words rounded-r12 bg-sunken px-[14px] py-[10px] font-mono fs-11 leading-[1.5]">{COMMAND}</code>
      </EntryCard>
    );
  }
  return (
    <EntryCard footer="The master account is an admin that no other admin can change." message="Two minutes: the name of the company, and the account that runs this farm." title="Welcome to Boldo Rende">
      <SetupForm code={code} company={farmOf().company} />
    </EntryCard>
  );
}
