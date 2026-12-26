/** `POST /api/uploads/:id/parts` — `{ partNumbers }`: assina as URLs das partes (o navegador faz o PUT). Só o dono (ou admin). */
import { errorResponse, json, readJson, requestCtx } from '@/lib/server/api';
import { signSceneUploadParts } from '@/lib/uploads/scene-upload';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const ctx = await requestCtx(request);
    const body = (await readJson(request)) as Record<string, unknown>;
    return json(await signSceneUploadParts(ctx, { ...body, id: (await params).id }));
  } catch (error) {
    return errorResponse(error);
  }
}
