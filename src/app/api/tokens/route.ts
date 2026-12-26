/**
 * `POST /api/tokens` — `{ name }`: um token pessoal do MCP (16/10/2026), para o Claude Code entrar no Rende como
 * quem está logado. Devolve o token UMA vez. (`src/lib/auth/api-token.ts`)
 */
import { createApiToken } from '@/lib/auth/api-token';
import { errorResponse, json, readJson, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  try {
    const ctx = await requestCtx(request);
    return json(await createApiToken(ctx, await readJson(request)), 201);
  } catch (error) {
    return errorResponse(error);
  }
}
