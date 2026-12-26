/**
 * `GET /api/jobs/:number/scene` — baixar a cena que subiu (15/10/2026): redireciona para o link
 * assinado do R2, que já baixa com o nome do arquivo. Quem vê o job (`src/lib/jobs/scene-download.ts`).
 */
import { sceneDownloadUrl } from '@/lib/jobs/scene-download';
import { errorResponse, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ number: string }> }): Promise<Response> {
  try {
    const ctx = await requestCtx(request);
    const url = await sceneDownloadUrl(ctx, { number: (await params).number });
    return new Response(null, { status: 302, headers: { Location: url, 'Cache-Control': 'no-store' } });
  } catch (error) {
    return errorResponse(error);
  }
}
