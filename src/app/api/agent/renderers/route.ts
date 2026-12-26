/**
 * `GET /api/agent/renderers` — os renderizadores que o `install/linux` pode instalar nesta farm, com o token da máquina
 * (etapa 8c). Uma linha de texto por renderizador: `src/lib/agent/renderers.ts`.
 */
import { linuxRendererList } from '@/lib/agent/renderers';
import { agentCtx } from '@/lib/agent/request';
import { errorResponse } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  try {
    return new Response(await linuxRendererList(await agentCtx(request)), { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
  } catch (error) {
    return errorResponse(error);
  }
}
