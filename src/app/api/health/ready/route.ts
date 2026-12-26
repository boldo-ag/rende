/**
 * `GET /api/health/ready` — readiness. É o que um monitor externo observa.
 *
 * Toca o banco (e confere se o schema e o cliente Prisma concordam). `503` quando não dá, porque
 * `200` com `{"ok":false}` no corpo é um monitor que nunca dispara — nenhum uptime checker lê JSON.
 */
import { readHealth } from '@/lib/health';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  const report = await readHealth();
  return Response.json(report, {
    status: report.ok ? 200 : 503,
    headers: { 'Cache-Control': 'no-store' },
  });
}
