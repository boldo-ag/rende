/**
 * `GET /api/health/live` — liveness. É o alvo do `HEALTHCHECK` do container e do Traefik.
 *
 * NÃO toca no banco, de propósito. Liveness responde "o processo está vivo?"; se ele dependesse
 * do Postgres, uma queda momentânea do banco faria o Docker matar e recriar o app — o contrário
 * do que se quer numa queda de banco. Quem pergunta "dá para servir tráfego?" é o `/ready`.
 *
 * Nem o `src/proxy.ts` toca o banco: com o pool do Postgres cheio (a queda de 13/10/2026), este
 * endpoint continua respondendo — o teste de carga da 0.8.1 o chamou a cada 2 s durante a trava.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(): Response {
  return Response.json({ ok: true, status: 'live' }, { headers: { 'Cache-Control': 'no-store' } });
}
