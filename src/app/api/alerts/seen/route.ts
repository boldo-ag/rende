/** `POST /api/alerts/seen` — "Mark all as seen": todos os alertas abertos ficam vistos por quem clicou. Só o admin. */
import { markAlertsSeen } from '@/lib/alerts/store';
import { errorResponse, json, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  try {
    return json({ seen: await markAlertsSeen(await requestCtx(request), {}) });
  } catch (error) {
    return errorResponse(error);
  }
}
