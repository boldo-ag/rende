/**
 * `POST /api/agent/tasks/:id/fail` — a tarefa falhou: o erro e o fim do log. Na terceira falha ela
 * fica FAILED. Tarefa que não é mais da máquina: 409, e nada muda.
 * O contrato: `src/lib/agent/protocol.ts`.
 */
import { fail } from '@/lib/agent/api';
import { FailRequest } from '@/lib/agent/protocol';
import { agentCtx } from '@/lib/agent/request';
import { errorResponse, json, readJson } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const ctx = await agentCtx(request);
    return json(await fail(ctx, (await params).id, FailRequest.parse(await readJson(request))));
  } catch (error) {
    return errorResponse(error);
  }
}
