/**
 * `POST /api/agent/tasks/:id/upload-urls` — `{ files: [{ name, bytes }] }`: os links (PUT) para subir
 * as saídas da tarefa ao R2, um por arquivo, com o tamanho exato. Só para a tarefa que a máquina
 * segura (senão 409 `TASK_NOT_HELD`). O contrato: `src/lib/agent/protocol.ts`.
 */
import { uploadUrls } from '@/lib/agent/api';
import { UploadUrlsRequest } from '@/lib/agent/protocol';
import { agentCtx } from '@/lib/agent/request';
import { errorResponse, json, readJson } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const ctx = await agentCtx(request);
    return json(await uploadUrls(ctx, (await params).id, UploadUrlsRequest.parse(await readJson(request))));
  } catch (error) {
    return errorResponse(error);
  }
}
