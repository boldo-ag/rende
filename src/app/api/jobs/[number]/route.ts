/**
 * `PATCH /api/jobs/:number` — `{ priority }`: mudar a prioridade; `{ plannerProject }` (marco 12): o projeto do
 * Planner (o código, ou `null`). `DELETE /api/jobs/:number` — apagar
 * o job parado, com os frames dele no R2 (marco 6). Dono ou admin (`src/lib/jobs/commands.ts`).
 */
import { deleteJob, setJobPlannerProject, setJobPriority } from '@/lib/jobs/commands';
import { errorResponse, json, readJson, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PATCH(request: Request, { params }: { params: Promise<{ number: string }> }): Promise<Response> {
  try {
    const ctx = await requestCtx(request);
    const body = (await readJson(request)) as Record<string, unknown>;
    const input = { ...body, number: (await params).number };
    return json('plannerProject' in body ? await setJobPlannerProject(ctx, input) : await setJobPriority(ctx, input));
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ number: string }> }): Promise<Response> {
  try {
    const ctx = await requestCtx(request);
    return json(await deleteJob(ctx, await params));
  } catch (error) {
    return errorResponse(error);
  }
}
