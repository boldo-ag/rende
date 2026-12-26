/**
 * O NOME do cookie da sessão, visto de fora do pacote da Conta (o `src/proxy.ts`, a leitura da
 * sessão sem a Conta e o `scripts/dev-session.ts`). Puro: nada de `Request`, nada de Next.
 *
 * São os nomes do pacote da Conta (uma pasta que não vem neste repositório, decisão de 13/10/2026 em
 * notas internas): `__Host-rende-session` em HTTPS, e `rende-session-rende` em
 * `http://localhost` (o `__Host-` exige HTTPS, e os cookies de localhost valem para todas as
 * portas: o sufixo separa o Rende de outro app nosso e do Planner no mesmo Mac). O prefixo `__Host-` só vale
 * com `Secure`, sem `Domain`: o cookie nasceu neste host, e um vizinho de `*.example.com` não consegue
 * plantar uma sessão aqui. O Rende tem host próprio (`render.example.com`), então o mesmo nome dos
 * outros apps nunca se cruza com o deles. Em HTTPS, por isso, SÓ o nome com prefixo vale.
 *
 * O pacote calcula o mesmo nome sozinho (`conta.nomeDoCookie`), e os dois têm que bater.
 */

/** O slug do Rende na Conta (o claim `app` do token, e o sufixo do cookie em http). */
export const CONTA_APP = 'rende';

export const SESSION_COOKIE_SECURE = '__Host-rende-session';
export const SESSION_COOKIE_PLAIN = `rende-session-${CONTA_APP}`;

/** Os dois nomes, para quem só pergunta "tem cara de quem está logado?" (o proxy). */
export const SESSION_COOKIE_NAMES: readonly string[] = [SESSION_COOKIE_SECURE, SESSION_COOKIE_PLAIN];

/** O nome que vale para uma origem: `https://` ganha o prefixo, `http://` não. */
export function sessionCookieName(appUrl: string | undefined): string {
  return (appUrl ?? '').trim().toLowerCase().startsWith('https://') ? SESSION_COOKIE_SECURE : SESSION_COOKIE_PLAIN;
}
