/**
 * `POST /api/agent/tests/:id/preview-url` — o link (PUT) para subir o frame do teste de receita, que vira a
 * miniatura do `test_result` (21/12/2026). Só PNG ou JPEG. Teste que não é mais da máquina: 409.
 */
import { testPreviewUrl } from '@/lib/agent/api';
import { agentCtx } from '@/lib/agent/request';
import { errorResponse, json, readJson } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const ctx = await agentCtx(request);
    return json(await testPreviewUrl(ctx, (await params).id, await readJson(request)));
  } catch (error) {
    return errorResponse(error);
  }
}
