/**
 * `POST /api/agent/recipes` — o agente manda as receitas do banco que achou na máquina e recebe o texto das que
 * estão ligadas na farm (21/12/2026, etapa 5 de notas internas). O contrato:
 * `src/lib/agent/protocol.ts`.
 */
import { syncRecipes } from '@/lib/agent/api';
import { agentCtx } from '@/lib/agent/request';
import { errorResponse, json, readJson } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  try {
    return json(await syncRecipes(await agentCtx(request), await readJson(request)));
  } catch (error) {
    return errorResponse(error);
  }
}
