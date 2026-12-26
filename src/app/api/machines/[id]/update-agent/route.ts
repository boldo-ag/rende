/**
 * `POST /api/machines/:id/update-agent` — "Update agent" (marco 8, só admin): o agente para na hora,
 * baixa a versão nova do servidor e reinicia (`requestAgentUpdate`, `src/lib/machines/commands.ts`).
 */
import { requestAgentUpdate } from '@/lib/machines/commands';
import { errorResponse, json, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const ctx = await requestCtx(request);
    return json(await requestAgentUpdate(ctx, { machineId: (await params).id }));
  } catch (error) {
    return errorResponse(error);
  }
}
