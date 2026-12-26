/** `/settings/password` — trocar a própria senha no login próprio (etapa 8b). Com a Conta, 404. */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { ChangePasswordForm } from '@/components/auth/change-password-form';
import { OVERLINE, PAGE_TITLE } from '@/components/ui/classes';
import { loginMode } from '@/lib/auth/mode';
import { getSessionUser } from '@/lib/auth/session';

export const metadata: Metadata = { title: 'Change password' };

export default async function PasswordPage({ searchParams }: { readonly searchParams: Promise<{ changed?: string }> }) {
  const user = await getSessionUser();
  if (user === null || loginMode() !== 'password') notFound();
  const { changed } = await searchParams;
  return (
    <div className="mx-auto flex w-full max-w-[720px] flex-col gap-[20px] px-[16px] pb-[48px] pt-[16px] sm:px-[28px]">
      <header className="flex flex-col gap-[8px]">
        <span className={OVERLINE}>Settings</span>
        <h1 className={PAGE_TITLE}>Change password</h1>
        <p className="m-0 fs-12.5 leading-[1.5] text-fg-secondary">Your other sessions are signed out, and your Claude tokens stop working: create new ones after.</p>
      </header>
      {changed === undefined ? null : (
        <p className="m-0 rounded-r12 bg-brand-soft px-[14px] py-[10px] fs-12 text-brand-text" role="status">
          Your password is changed.
        </p>
      )}
      <section className="rounded-surface bg-card px-[20px] py-[18px]">
        <ChangePasswordForm email={user.email} name={user.name ?? ''} />
      </section>
    </div>
  );
}
