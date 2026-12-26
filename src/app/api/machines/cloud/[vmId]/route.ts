/**
 * `GET /api/machines/cloud/:vmId` — o andamento da subida de uma máquina na nuvem (os 4 passos, com o
 * tempo de cada um), para o diálogo "Setting up", que pergunta a cada 3 s (marco 11). Só admin.
 */
import { cloudProgress } from '@/lib/cloud/vms';
import { errorResponse, json, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ vmId: string }> }): Promise<Response> {
  try {
    const ctx = await requestCtx(request);
    return json(await cloudProgress(ctx, (await params).vmId));
  } catch (error) {
    return errorResponse(error);
  }
}
