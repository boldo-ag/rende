/** `GET /api/recipes/:id/file?version=3` — o "Export": o YAML de uma versão (sem ela, a mais nova). Só admin. */
import { recipeFile } from '@/lib/recipes/settings';
import { errorResponse, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const file = await recipeFile(await requestCtx(request), { id: (await params).id, version: new URL(request.url).searchParams.get('version') });
    return new Response(file.yaml, { headers: { 'Content-Type': 'application/yaml; charset=utf-8', 'Content-Disposition': `attachment; filename="${file.name}"`, 'Cache-Control': 'no-store' } });
  } catch (error) {
    return errorResponse(error);
  }
}
