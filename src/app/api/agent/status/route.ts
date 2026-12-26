/**
 * `POST /api/agent/status` — o estado da máquina (marco 9), a cada 30 s: as placas, a CPU, a memória, o
 * disco; o log pedido; o "Clean cache" atendido. Volta o que o admin pediu (`update`, `restart`,
 * `clean`, `sendLog`). O contrato: `src/lib/agent/protocol.ts`.
 */
import { status } from '@/lib/agent/api';
import { agentCtx } from '@/lib/agent/request';
import { errorResponse, json, readJson } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  try {
    const ctx = await agentCtx(request);
    return json(await status(ctx, await readJson(request)));
  } catch (error) {
    return errorResponse(error);
  }
}
