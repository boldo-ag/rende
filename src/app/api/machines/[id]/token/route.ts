/**
 * `POST /api/machines/:id/token` — token novo para a máquina (os anteriores param de valer). O admin,
 * ou o dono da máquina (marco 7). Devolve o token UMA vez.
 */
import { issueMachineToken } from '@/lib/machines/commands';
import { errorResponse, json, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const ctx = await requestCtx(request);
    return json(await issueMachineToken(ctx, { machineId: (await params).id }), 201);
  } catch (error) {
    return errorResponse(error);
  }
}
