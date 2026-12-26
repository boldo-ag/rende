/**
 * `POST /api/agent/tasks/:id/frames` — `{ frame, files: [{ name, bytes, key }] }`: um frame da tarefa
 * terminou e os arquivos dele já estão no R2 (os frames ao vivo, 0.7.0). Registra os arquivos e conta
 * o frame, e o painel o mostra na hora. Só para a tarefa que a máquina segura, e em ordem (senão 409).
 * O contrato: `src/lib/agent/protocol.ts`.
 */
import { frame } from '@/lib/agent/api';
import { FrameRequest } from '@/lib/agent/protocol';
import { agentCtx } from '@/lib/agent/request';
import { errorResponse, json, readJson } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const ctx = await agentCtx(request);
    return json(await frame(ctx, (await params).id, FrameRequest.parse(await readJson(request))));
  } catch (error) {
    return errorResponse(error);
  }
}
