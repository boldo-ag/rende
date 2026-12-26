/**
 * A TRAVA DE ORIGEM das escritas do painel (copiada do `originAllowed` do MCP de outro app nosso,
 * `src/lib/mcp/http.ts` de lá): um `POST` que vem de um navegador traz o cabeçalho `Origin`, e
 * ele tem que ser o do próprio Rende.
 *
 * POR QUE, SE O COOKIE JÁ É `SameSite=Lax`
 * O `Lax` barra o site de FORA, mas "site" é o domínio registrável: `*.example.com` inteiro é o mesmo
 * site do `render.example.com`. Um app vizinho com uma falha conseguiria mandar um `POST` com o cookie
 * da pessoa. O `Origin` diz a ORIGEM exata (`https://render.example.com`), e é ela que se confere.
 *
 * Pedido sem `Origin` não é navegador (curl, um script, o agente) e passa: a sessão continua sendo
 * conferida na rota. Quem roda no `src/proxy.ts` chama isto; nada aqui lê o ambiente sozinho.
 */

/** A origem do app (`https://render.example.com`), tirada do `AUTH_URL`, ou `null`. */
export function canonicalOrigin(appUrl: string | undefined): string | null {
  if (appUrl === undefined || appUrl.trim() === '') return null;
  try {
    return new URL(appUrl.trim()).origin;
  } catch {
    return null;
  }
}

/** O `Origin` do pedido pode escrever? Sem `Origin`: sim. Com ele: só o do próprio app. */
export function originAllowed(origin: string | null, appUrl: string | undefined): boolean {
  if (origin === null) return true;
  return origin === canonicalOrigin(appUrl);
}
