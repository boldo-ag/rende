/**
 * `POST /api/uploads/:id/complete` — `{ parts, sceneFile, name }`: fecha o multipart, confere o
 * tamanho e cria o job em DRAFT, com a tarefa de probe. Repetir responde o mesmo job.
 */
import { errorResponse, json, readJson, requestCtx } from '@/lib/server/api';
import { completeSceneUpload } from '@/lib/uploads/scene-upload';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const ctx = await requestCtx(request);
    const body = (await readJson(request)) as Record<string, unknown>;
    return json(await completeSceneUpload(ctx, { ...body, id: (await params).id }));
  } catch (error) {
    return errorResponse(error);
  }
}
