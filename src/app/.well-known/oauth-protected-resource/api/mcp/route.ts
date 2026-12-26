/**
 * A mesma ficha do recurso, no endereço que a RFC 9728 monta a partir do recurso
 * (`/.well-known/oauth-protected-resource/api/mcp`): há cliente que pede este (16/10/2026).
 */
import { protectedResourceMetadata } from '@/lib/mcp/conector';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(): Response {
  const ficha = protectedResourceMetadata();
  if (ficha === null) return Response.json({ error: 'This server does not take the Claude app connector.' }, { status: 404 });
  return Response.json(ficha, { headers: { 'cache-control': 'public, max-age=0, s-maxage=300' } });
}
