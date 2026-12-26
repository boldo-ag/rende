/**
 * `POST /api/agent/heartbeat` — o sinal de vida (a cada 15 s), com a tarefa e os frames feitos.
 * Renova o aluguel; responde `{ stop: true }` se a tarefa foi cancelada ou não é mais da máquina.
 * O contrato: `src/lib/agent/protocol.ts`.
 */
import { heartbeat } from '@/lib/agent/api';
import { HeartbeatRequest } from '@/lib/agent/protocol';
import { agentCtx } from '@/lib/agent/request';
import { errorResponse, json, readJson } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  try {
    const ctx = await agentCtx(request);
    return json(await heartbeat(ctx, HeartbeatRequest.parse(await readJson(request))));
  } catch (error) {
    return errorResponse(error);
  }
}
