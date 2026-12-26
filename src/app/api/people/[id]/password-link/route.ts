/** `POST /api/people/:id/password-link` — um link de senha nova para entregar. Só admin, no login próprio (`src/lib/people/people.ts`). */
import { givePasswordLink } from '@/lib/people/people';
import { errorResponse, json, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    return json(await givePasswordLink(await requestCtx(request), (await params).id), 201);
  } catch (error) {
    return errorResponse(error);
  }
}
