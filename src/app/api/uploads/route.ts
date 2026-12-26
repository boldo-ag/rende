/**
 * `POST /api/uploads` — `{ fileName, sizeBytes, thumbBytes }`: começa o envio de uma cena. Abre o
 * multipart no R2 e devolve o id (o do job que nasce no fim), as partes e o PUT do thumb. Os bytes
 * NÃO passam por aqui (`src/lib/uploads/scene-upload.ts`).
 */
import { errorResponse, json, readJson, requestCtx } from '@/lib/server/api';
import { startSceneUpload } from '@/lib/uploads/scene-upload';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  try {
    const ctx = await requestCtx(request);
    return json(await startSceneUpload(ctx, await readJson(request)), 201);
  } catch (error) {
    return errorResponse(error);
  }
}
