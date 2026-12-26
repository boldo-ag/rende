/**
 * `POST /api/agent/claim` — a máquina pede tarefa (corpo `{}`). Volta a tarefa ou
 * `{ task: null }`. Pegar é atômico (`src/lib/db/queue-sql.ts`); a máquina que pede segurando outra
 * perde a antiga para a fila. O contrato: `src/lib/agent/protocol.ts`.
 */
import { claim } from '@/lib/agent/api';
import { ClaimRequest } from '@/lib/agent/protocol';
import { agentCtx } from '@/lib/agent/request';
import { errorResponse, json, readJson } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  try {
    const ctx = await agentCtx(request);
    return json(await claim(ctx, ClaimRequest.parse(await readJson(request))));
  } catch (error) {
    return errorResponse(error);
  }
}
