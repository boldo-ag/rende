/**
 * `POST /api/alerts/:id/:action` — `seen`, `dismiss`, `snooze` (2 h) ou `apply` (a sugestão, `{ suggestion }` no
 * corpo: subir a prioridade, ligar máquinas na nuvem). Só o admin (`src/lib/alerts/store.ts`).
 */
import { runAlertAction } from '@/lib/alerts/store';
import { cloudsFromEnv } from '@/lib/cloud/env';
import { errorResponse, json, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: { params: Promise<{ id: string; action: string }> }): Promise<Response> {
  try {
    const ctx = await requestCtx(request);
    const body = (await request.json().catch(() => ({}))) as { suggestion?: unknown };
    return json(await runAlertAction(ctx, { ...(await params), suggestion: body.suggestion }, { clouds: cloudsFromEnv() }));
  } catch (error) {
    return errorResponse(error);
  }
}
