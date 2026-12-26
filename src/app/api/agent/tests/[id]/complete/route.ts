/**
 * `POST /api/agent/tests/:id/complete` — o resultado do teste de receita (21/12/2026): o que o agente achou, o
 * comando, as linhas do log que bateram e os arquivos. Teste que não é mais da máquina: 409.
 */
import { testComplete } from '@/lib/agent/api';
import { agentCtx } from '@/lib/agent/request';
import { errorResponse, json, readJson } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const ctx = await agentCtx(request);
    return json(await testComplete(ctx, (await params).id, await readJson(request)));
  } catch (error) {
    return errorResponse(error);
  }
}
