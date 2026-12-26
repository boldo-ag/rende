/**
 * `POST /api/jobs/:number/deliver` — pede a entrega no Drive (0.9.0): "Deliver to Drive", "Deliver
 * again", ou os frames guardados de um job FAILED/CANCELED. Dono ou admin, com o job assentado
 * (`src/lib/delivery/request.ts`). Quem entrega é o worker.
 */
import { requestDelivery } from '@/lib/delivery/request';
import { errorResponse, json, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: { params: Promise<{ number: string }> }): Promise<Response> {
  try {
    const ctx = await requestCtx(request);
    return json(await requestDelivery(ctx, await params));
  } catch (error) {
    return errorResponse(error);
  }
}
