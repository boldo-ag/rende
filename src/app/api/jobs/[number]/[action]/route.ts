/**
 * `POST /api/jobs/:number/:action` — `submit`, `pause`, `resume`, `cancel` ou `retry` (as falhas).
 * Dono ou admin; a ação tem que valer no status de agora (`src/lib/jobs/commands.ts`).
 */
import { runJobAction } from '@/lib/jobs/commands';
import { errorResponse, json, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: { params: Promise<{ number: string; action: string }> }): Promise<Response> {
  try {
    const ctx = await requestCtx(request);
    return json(await runJobAction(ctx, await params));
  } catch (error) {
    return errorResponse(error);
  }
}
