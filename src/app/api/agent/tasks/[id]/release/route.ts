/**
 * `POST /api/agent/tasks/:id/release` — o agente vai parar (Ctrl-C, o serviço desligando) e devolve
 * a tarefa: ela volta para a fila como LOST, sem contar falha. Tarefa que não é mais da máquina:
 * 409, e nada muda. O contrato: `src/lib/agent/protocol.ts`.
 */
import { release } from '@/lib/agent/api';
import { ReleaseRequest } from '@/lib/agent/protocol';
import { agentCtx } from '@/lib/agent/request';
import { errorResponse, json, readJson } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const ctx = await agentCtx(request);
    return json(await release(ctx, (await params).id, ReleaseRequest.parse(await readJson(request))));
  } catch (error) {
    return errorResponse(error);
  }
}
