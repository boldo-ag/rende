/**
 * As duas pontas HTTP do login próprio (etapa 8b): de onde veio o pedido, e o cookie da sessão na resposta. O cookie tem
 * o mesmo nome e as mesmas travas do da Conta (`session-cookie.ts`): `HttpOnly`, `SameSite=Lax` e, em HTTPS, `Secure`
 * com o prefixo `__Host-`. Quem decide se a sessão vale é o banco (30 dias depois do último uso); o prazo do cookie só
 * precisa ser maior.
 */

import { systemCtx } from '@/lib/request-ctx';
import type { Ctx } from '@/lib/ctx';
import { json } from '@/lib/server/api';

import type { From, OpenedSession } from './local';
import { SESSION_COOKIE_NAMES, SESSION_COOKIE_SECURE, sessionCookieName } from './session-cookie';
import { hashSessionToken } from './sessions';

const COOKIE_SECONDS = 400 * 86_400;

/** O último endereço do `X-Forwarded-For` é o que o proxy da frente (o Caddy) escreveu; os de antes, quem pede inventa. */
export function requestFrom(request: Request): From {
  const address = request.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim();
  return { address: address === undefined || address === '' ? 'unknown' : address.slice(0, 64), userAgent: request.headers.get('user-agent')?.slice(0, 300) ?? null };
}

/** O `Ctx` de quem ainda não entrou. */
export const doorCtx = (request?: Request): Ctx => systemCtx('auth.local', request);

function cookie(value: string, seconds: number): string {
  const name = sessionCookieName(process.env['AUTH_URL']);
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${name === SESSION_COOKIE_SECURE ? '; Secure' : ''}`;
}

/** A resposta de quem entrou: o cookie, e nada do valor dele no corpo. */
export function signedIn(session: OpenedSession): Response {
  const response = json({ ok: true });
  response.headers.append('Set-Cookie', cookie(session.token, COOKIE_SECONDS));
  return response;
}

/** O "Sign out": apaga a sessão deste navegador, limpa o cookie e volta para a porta. */
export async function signedOut(request: Request): Promise<Response> {
  const values = (request.headers.get('cookie') ?? '').split(';').flatMap((part) => {
    const at = part.indexOf('=');
    return at > 0 && SESSION_COOKIE_NAMES.includes(part.slice(0, at).trim()) ? [part.slice(at + 1).trim()] : [];
  });
  await doorCtx(request).db.sessaoConta.deleteMany({ where: { id: { in: values.map(hashSessionToken) } } });
  return new Response(null, { status: 303, headers: { Location: '/signin', 'Cache-Control': 'no-store', 'Set-Cookie': cookie('', 0) } });
}
