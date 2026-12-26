/**
 * `POST /api/agent/tests/claim` — a pista 0 da máquina pergunta, entre uma tarefa e outra, se o admin mandou
 * um teste de receita para ela (21/12/2026, etapa 4). Volta `{ test }` ou `{ test: null }`. O contrato:
 * `src/lib/agent/protocol.ts`.
 */
import { testClaim } from '@/lib/agent/api';
import { agentCtx } from '@/lib/agent/request';
import { errorResponse, json } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  try {
    return json(await testClaim(await agentCtx(request)));
  } catch (error) {
    return errorResponse(error);
  }
}
