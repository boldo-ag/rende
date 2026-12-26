/**
 * `DELETE /api/tokens/:id` — revogar um token pessoal do MCP (16/10/2026): para de valer na hora. Só o dono.
 */
import { revokeApiToken } from '@/lib/auth/api-token';
import { errorResponse, json, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const ctx = await requestCtx(request);
    return json(await revokeApiToken(ctx, { id: (await params).id }));
  } catch (error) {
    return errorResponse(error);
  }
}
