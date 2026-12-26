/**
 * `POST /api/machines/:id/maintenance` — `{ action: 'restart' | 'clean' | 'log' }` (marco 9, só admin):
 * "Restart machine", "Clean cache" e "Show agent log". O agente pega no próximo estado (até 30 s);
 * `requestMaintenance`, em `src/lib/machines/commands.ts`.
 */
import { requestMaintenance } from '@/lib/machines/commands';
import { errorResponse, json, readJson, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const ctx = await requestCtx(request);
    const body = (await readJson(request)) as Record<string, unknown>;
    return json(await requestMaintenance(ctx, { ...body, machineId: (await params).id }));
  } catch (error) {
    return errorResponse(error);
  }
}
