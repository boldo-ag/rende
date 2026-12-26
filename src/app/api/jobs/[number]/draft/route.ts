/**
 * `/api/jobs/:number/draft` — o rascunho que nasceu do envio (`src/lib/jobs/draft.ts`). Dono ou admin.
 *
 *   GET   o que a tela de envio mostra (o probe, os takes, as texturas faltando, o bloqueio); a
 *         tela pede de novo a cada 2 s enquanto o probe anda
 *   POST  `{ name, frames, take, chunkSize, priority, deadline }`: grava e manda para a farm ("Render")
 */
import { NotFoundError } from '@/lib/errors';
import { getJobDraft, sendDraft } from '@/lib/jobs/draft';
import { errorResponse, json, readJson, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ number: string }> }): Promise<Response> {
  try {
    const { number } = await params;
    const draft = await getJobDraft(await requestCtx(request), { number });
    if (draft === null) throw new NotFoundError('Job', `#${number}`);
    return json(draft);
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ number: string }> }): Promise<Response> {
  try {
    const ctx = await requestCtx(request);
    const body = (await readJson(request)) as Record<string, unknown>;
    return json(await sendDraft(ctx, { ...body, number: (await params).number }));
  } catch (error) {
    return errorResponse(error);
  }
}
