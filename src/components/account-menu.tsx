'use client';

/**
 * O AVATAR de quem entrou, no canto da barra do topo — o desenho de outro app nosso: as iniciais num
 * círculo de 28px que abre um popover leve com o nome, o email, o papel e o "Sign out".
 *
 * `signOutPath` é a saída do pacote da Conta (`/api/conta/sair`): um POST comum de
 * formulário, e o pacote apaga a sessão aqui e leva o navegador para sair na Conta também (uma
 * Server Action não segue esse redirect para outro site). Sem a Conta configurada (o Mac com o
 * `dev:session`), o item não aparece: a sessão de desenvolvimento vence sozinha ou some com o
 * `npm run dev:session` de novo.
 *
 * O APP DESKTOP (16/10/2026): "Get the desktop app" leva a `/desktop`, e o "Sign out" do site some dentro do app
 * (`ui-web-only`, pelo `globals.css`): lá ele levaria para a saída da Conta no navegador, e o app tem o "Sign Out"
 * do menu dele, que apaga só a sessão do app.
 *
 * O MCP (16/10/2026): "Use Rende in Claude" leva a `/connections`, com o token do Claude Code e o endereço do app
 * do Claude.
 *
 * OS RENDERIZADORES (22/12/2026, etapa 7): "Renderers" leva a `/settings/renderers`, só para o admin. Desde a etapa
 * 8b, os links que dependem da pessoa ("People", "Renderers", "Change password") chegam prontos em `links`.
 *
 * O TEMA (21/10/2026): Light, Dark e System moram aqui; o lugar dele na barra do topo ficou para o sininho dos
 * alertas. Dentro do app da casa (23/10/2026) o bloco some
 * (`ui-shell__theme`, pelo `globals.css`): o tema é o do app da casa.
 */

import { Popover } from '@heroui/react';
import Link from 'next/link';

import { useFarm } from '@/components/farm-context';
import { SourceNotice } from '@/components/source-notice';
import { ThemeToggle } from '@/components/theme-toggle';
import { OVERLINE } from '@/components/ui/classes';
import { MENU_POPOVER } from '@/components/ui/menu';
import { Monogram } from '@/components/ui/monogram';
import type { AccountLink } from '@/lib/auth/account-links';

export interface AccountUser {
  readonly name: string;
  readonly email: string;
  /** O papel, já em palavra (`Admin`, `Artist`). */
  readonly role: string;
  /** A foto da Conta (21/10/2026), ou `null`: as iniciais. */
  readonly photo?: string | null;
}

export function AccountMenu({ user, signOutPath, links = [] }: { readonly user: AccountUser; readonly signOutPath?: string; readonly links?: readonly AccountLink[] }) {
  const farm = useFarm();
  return (
    <Popover>
      <Popover.Trigger aria-label={`Account: ${user.name}`} className="flex flex-none cursor-pointer rounded-full">
        <Monogram email={user.email} image={user.photo ?? null} name={user.name} size={28} />
      </Popover.Trigger>
      <Popover.Content className={`${MENU_POPOVER} flex w-[280px] flex-col gap-[10px] p-[12px]`} offset={6} placement="bottom end">
        <span className="flex min-w-0 flex-col gap-[2px]">
          <span className="truncate fs-12.5 font-semibold">{user.name}</span>
          <span className="truncate fs-10.5 text-fg-tertiary">{user.email}</span>
          <span className="mt-[6px] fs-10.5 text-fg-muted">{user.role}</span>
        </span>
        <span className="ui-shell__theme flex flex-col gap-[6px] border-t border-edge pt-[10px]">
          <span className={`px-[2px] ${OVERLINE}`}>Theme</span>
          <ThemeToggle className="w-full" labels />
        </span>
        {links.map((link) => (
          <Link className="flex h-[32px] items-center rounded-r9 px-[10px] fs-12 text-fg no-underline hover:bg-ink-hover" href={link.href} key={link.href} prefetch={false}>
            {link.label}
          </Link>
        ))}
        {farm.desktop ? (
          <Link className="ui-web-only flex h-[32px] items-center rounded-r9 px-[10px] fs-12 text-fg no-underline hover:bg-ink-hover" href="/desktop" prefetch={false}>
            Get the desktop app
          </Link>
        ) : null}
        <Link className="flex h-[32px] items-center rounded-r9 px-[10px] fs-12 text-fg no-underline hover:bg-ink-hover" href="/connections" prefetch={false}>
          Use Rende in Claude
        </Link>
        {signOutPath === undefined ? null : (
          <form action={signOutPath} className="ui-web-only flex" method="post">
            <button className="flex h-[32px] w-full cursor-pointer items-center rounded-r9 px-[10px] text-left fs-12 text-fg hover:bg-ink-hover" type="submit">
              Sign out
            </button>
          </form>
        )}
        <SourceNotice />
      </Popover.Content>
    </Popover>
  );
}
