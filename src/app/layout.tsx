/**
 * O layout raiz (o de outro app nosso). `data-client="desktop"` no `<html>` quando a request veio do app desktop (16/10/2026:
 * o cabeçalho `X-Rende-Client`, `desktop-bridge.ts`), e `data-platform` diz se é Mac ou Windows: o CSS desenha a
 * faixa dos semáforos do Mac e esconde o que é só do navegador. `data-client="lite"` quando veio do app da casa (23/10/2026,
 * `lite/<versão>`): o CSS e o tema fazem o modo do app da casa. Vem do servidor, nunca de um `if (isElectron)`.
 *
 * As FONTES (Barlow e Inter) vêm do `@font-face` de `docs/design/tokens.css`, servidas de
 * `public/fonts/`, e chegam aqui pelo `globals.css`. O HeroUI v3 não tem provider: é o React Aria
 * por baixo, e a folha dele entra pelo `globals.css` também — outro app nosso não usa provider, e o Rende
 * também não.
 *
 * `suppressHydrationWarning` no `<html>` é obrigatório e não é gambiarra: o `<ThemeScript>`
 * escreve `data-theme` no elemento antes da hidratação, então o DOM real diverge do HTML que o
 * servidor mandou — de propósito. O escopo é só este elemento.
 *
 * Tudo que a pessoa lê é em inglês, `metadata` incluída.
 */
import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import type { ReactNode } from 'react';

import { ThemeScript } from '@/components/theme-script';
import { CLIENT_HEADER, parseClientHeader } from '@/lib/client/desktop-bridge';
import { farmLine, farmOf } from '@/lib/farm';

import './globals.css';

export const metadata: Metadata = {
  title: {
    default: 'Boldo Rende',
    template: '%s · Boldo Rende',
  },
  description: farmLine(farmOf()),
  applicationName: 'Boldo Rende',
  // Ferramenta interna: nada aqui pertence a um índice de busca.
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  colorScheme: 'light dark',
};

export default async function RootLayout({ children }: { readonly children: ReactNode }) {
  const client = parseClientHeader((await headers()).get(CLIENT_HEADER));
  return (
    <html data-client={client.kind === 'desktop' || client.kind === 'lite' ? client.kind : undefined} data-platform={client.platform ?? undefined} lang="en" suppressHydrationWarning>
      <body className="min-h-dvh bg-canvas font-ui text-fg antialiased">
        <ThemeScript />
        {children}
      </body>
    </html>
  );
}
