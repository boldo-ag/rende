/** `GET /api/recipes/tests/:id/preview` — a miniatura (WebP) do frame do teste; sem imagem, 404. Só admin. */
import { recipeTestPreview } from '@/lib/recipes/tests';
import { errorResponse, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const image = await recipeTestPreview(await requestCtx(request), (await params).id);
    if (image === null) return new Response(null, { status: 404 });
    return new Response(new Uint8Array(image), { headers: { 'Content-Type': 'image/webp', 'Cache-Control': 'private, max-age=86400' } });
  } catch (error) {
    return errorResponse(error);
  }
}
