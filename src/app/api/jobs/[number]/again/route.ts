/**
 * `POST /api/jobs/:number/again` — "Render again" (marco 6): um job novo, já mandado, com a cena do
 * job `:number` no R2, sem upload. `{ name?, frames?, chunkSize?, priority? }`. Todo mundo logado
 * pode (o job novo é de quem pede); a cena tem que estar no R2 ainda (`src/lib/jobs/commands.ts`).
 */
import { renderAgain } from '@/lib/jobs/commands';
import { errorResponse, json, readJson, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: { params: Promise<{ number: string }> }): Promise<Response> {
  try {
    const ctx = await requestCtx(request);
    const body = (await readJson(request)) as Record<string, unknown>;
    const created = await renderAgain(ctx, { ...body, number: (await params).number });
    return json({ number: created.number, status: created.status, from: created.from }, 201);
  } catch (error) {
    return errorResponse(error);
  }
}
