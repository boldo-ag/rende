/** `GET /api/agent/renderers/:id` — o `install.linux` da receita, para o `install/linux` rodar (etapa 8c). */
import { linuxRendererScript } from '@/lib/agent/renderers';
import { agentCtx } from '@/lib/agent/request';
import { errorResponse } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const script = await linuxRendererScript(await agentCtx(request), (await params).id);
    return new Response(script, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
  } catch (error) {
    return errorResponse(error);
  }
}
