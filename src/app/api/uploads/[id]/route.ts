/** `DELETE /api/uploads/:id` — desiste do envio: aborta o multipart no R2 e apaga o thumb. Só o dono (ou admin). */
import { errorResponse, requestCtx } from '@/lib/server/api';
import { abortSceneUpload } from '@/lib/uploads/scene-upload';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const ctx = await requestCtx(request);
    await abortSceneUpload(ctx, { id: (await params).id });
    return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return errorResponse(error);
  }
}
