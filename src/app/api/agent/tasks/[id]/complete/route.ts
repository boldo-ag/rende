/**
 * `POST /api/agent/tasks/:id/complete` — a tarefa terminou: os frames, o tempo, os arquivos e, no
 * probe, o JSON do probe. Tarefa que não é mais da máquina: 409, e nada muda.
 * O contrato: `src/lib/agent/protocol.ts`.
 */
import { complete } from '@/lib/agent/api';
import { CompleteRequest } from '@/lib/agent/protocol';
import { agentCtx } from '@/lib/agent/request';
import { errorResponse, json, readJson } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const ctx = await agentCtx(request);
    return json(await complete(ctx, (await params).id, CompleteRequest.parse(await readJson(request))));
  } catch (error) {
    return errorResponse(error);
  }
}
