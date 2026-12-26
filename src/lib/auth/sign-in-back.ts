/**
 * A porta, com a volta inteira (16/10/2026, de outro app nosso) — para as páginas que o proxy deixa passar só porque HÁ um
 * cookie. O proxy (`src/proxy.ts`) só olha se o cookie existe; quem confere se a sessão VALE é a página. Com um
 * cookie velho, o login do app desktop (`/auth/desktop`) manda para `/signin` com a query intacta (o `challenge` e o
 * `state` do app), e a volta da Conta traz a pessoa de novo para cá. Puro.
 */

export const SIGN_IN = '/signin';

/** Para onde ir depois de entrar: só um caminho deste Rende, nunca um endereço de fora (nem `//outro`, nem `/\\outro`). */
export function safeReturn(raw: string | undefined, fallback = '/jobs'): string {
  if (raw === undefined || !raw.startsWith('/')) return fallback;
  try {
    const url = new URL(raw, 'http://rende.invalid');
    return url.origin === 'http://rende.invalid' ? `${url.pathname}${url.search}` : fallback;
  } catch {
    return fallback;
  }
}

export type SearchRecord = Readonly<Record<string, string | string[] | undefined>>;

/** O caminho com a query de volta, na ordem em que veio. */
export function pathWithSearch(pathname: string, search: SearchRecord): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    if (value === undefined) continue;
    for (const one of Array.isArray(value) ? value : [value]) query.append(key, one);
  }
  const text = query.toString();
  return text === '' ? pathname : `${pathname}?${text}`;
}

/** `/signin?callbackUrl=…`, a mesma forma que o proxy monta para quem chega sem cookie. */
export function signInBackTo(pathname: string, search: SearchRecord): string {
  return `${SIGN_IN}?callbackUrl=${encodeURIComponent(pathWithSearch(pathname, search))}`;
}

/**
 * Quem mandou a pessoa para a porta: o app do Rende no computador, o app da casa (o login dele leva `client=lite`,
 * 23/10/2026), ou ninguém em especial. A porta diz quem está esperando.
 */
export type SignInReason = 'desktop' | 'lite' | null;

export function signInReason(callbackPath: string): SignInReason {
  const [path, query = ''] = callbackPath.split('?');
  if (path !== '/auth/desktop') return null;
  return new URLSearchParams(query).get('client') === 'lite' ? 'lite' : 'desktop';
}
