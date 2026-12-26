/**
 * `GET /api/jobs/:number/frames` — "Download rendered frames" (marco 8): o zip dos frames que o job já
 * tem no R2 (a imagem principal e os AOVs), montado enquanto baixa (`src/lib/jobs/frames-zip.ts`).
 * Quem vê o job.
 */
import { renderedFramesZip } from '@/lib/jobs/frames-zip';
import { errorResponse, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ number: string }> }): Promise<Response> {
  try {
    const ctx = await requestCtx(request);
    const zip = await renderedFramesZip(ctx, { number: (await params).number }, request.signal);
    return new Response(zip.body, {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Length': String(zip.bytes),
        'Content-Disposition': `attachment; filename="${zip.fileName.replace(/["\\\r\n]/gu, '_')}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
