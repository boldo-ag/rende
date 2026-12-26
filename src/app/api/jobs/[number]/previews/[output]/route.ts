/**
 * `GET /api/jobs/:number/previews/:output` — a miniatura de um frame, para o card da página do job
 * (16/10/2026, `src/lib/jobs/frame-preview.ts`). O link nunca muda (é de uma saída só), então o
 * navegador guarda a miniatura de vez. Quem vê as imagens do job: o dono e o admin.
 */
import { framePreview } from '@/lib/jobs/frame-preview';
import { errorResponse, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ number: string; output: string }> }): Promise<Response> {
  try {
    const ctx = await requestCtx(request);
    const { number, output } = await params;
    const bytes = await framePreview(ctx, { number, output });
    // Uma cópia de ~20 KB com o `ArrayBuffer` próprio, que é o que o `Response` aceita.
    return new Response(new Uint8Array(bytes), {
      headers: {
        'Content-Type': 'image/webp',
        'Content-Length': String(bytes.byteLength),
        // `private`: a miniatura é de quem vê o job, nenhum cache do caminho guarda.
        'Cache-Control': 'private, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
