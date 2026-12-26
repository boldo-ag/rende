/**
 * `POST /api/agent/tasks/:id/yield` — a máquina cedeu no fim de um frame para um job urgente (marco
 * 5): os frames feitos ficam DONE, e o resto volta para a fila como uma tarefa nova. Tarefa que não é
 * mais da máquina: 409, e nada muda. O contrato: `src/lib/agent/protocol.ts`.
 */
import { yieldTo } from '@/lib/agent/api';
import { YieldRequest } from '@/lib/agent/protocol';
import { agentCtx } from '@/lib/agent/request';
import { errorResponse, json, readJson } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const ctx = await agentCtx(request);
    return json(await yieldTo(ctx, (await params).id, YieldRequest.parse(await readJson(request))));
  } catch (error) {
    return errorResponse(error);
  }
}
