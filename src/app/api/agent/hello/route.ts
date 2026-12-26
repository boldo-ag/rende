/**
 * `POST /api/agent/hello` — a máquina se apresenta (sistema, versões, GPUs) e recebe o nome dela e
 * os tempos (sinal de vida, espera da fila, aluguel). O token é conferido antes do corpo.
 * O contrato: `src/lib/agent/protocol.ts`.
 */
import { hello } from '@/lib/agent/api';
import { HelloRequest } from '@/lib/agent/protocol';
import { agentCtx } from '@/lib/agent/request';
import { errorResponse, json, readJson } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  try {
    const ctx = await agentCtx(request);
    return json(await hello(ctx, HelloRequest.parse(await readJson(request))));
  } catch (error) {
    return errorResponse(error);
  }
}
