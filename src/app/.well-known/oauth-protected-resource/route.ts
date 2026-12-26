/**
 * RFC 9728: "eu sou este recurso, e quem manda em mim é a Conta" (16/10/2026). É o primeiro documento que
 * o app do Claude busca depois do 401 do `/api/mcp` (`src/lib/mcp/conector.ts`). Fora de `/api/`, por isso na
 * lista pública do `src/proxy.ts`.
 */
import { protectedResourceMetadata } from '@/lib/mcp/conector';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(): Response {
  const ficha = protectedResourceMetadata();
  if (ficha === null) return Response.json({ error: 'This server does not take the Claude app connector.' }, { status: 404 });
  return Response.json(ficha, { headers: { 'cache-control': 'public, max-age=0, s-maxage=300' } });
}
