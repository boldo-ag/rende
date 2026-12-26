/** `POST /api/uploads/:id/thumb` — `{ bytes }`: o artista trocou o `.c4d` do zip; assina o PUT do thumb novo. */
import { errorResponse, json, readJson, requestCtx } from '@/lib/server/api';
import { signSceneThumb } from '@/lib/uploads/scene-upload';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const ctx = await requestCtx(request);
    const body = (await readJson(request)) as Record<string, unknown>;
    return json(await signSceneThumb(ctx, { ...body, id: (await params).id }));
  } catch (error) {
    return errorResponse(error);
  }
}
