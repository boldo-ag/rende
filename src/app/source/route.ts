/**
 * `/source` — o código da versão que está no ar, que a seção 13 da AGPL pede para oferecer a quem usa o Rende pela rede.
 * Quem muda o Rende põe em `RENDE_SOURCE_URL` o endereço do código dele.
 */
import { APP_VERSION } from '@/lib/health';

export const dynamic = 'force-dynamic';

const REPOSITORY = 'https://github.com/boldo-ag/rende';

export function GET(): Response {
  const own = process.env['RENDE_SOURCE_URL']?.trim() ?? '';
  const ours = /^\d+\.\d+\.\d+(?:-[\w.]+)?$/u.test(APP_VERSION) ? `${REPOSITORY}/tree/v${APP_VERSION}` : REPOSITORY;
  return new Response(null, { status: 302, headers: { Location: /^https?:\/\//u.test(own) ? own : ours } });
}
