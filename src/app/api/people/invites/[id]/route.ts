/** `DELETE /api/people/invites/:id` — cancela o convite. Só admin, no login próprio (`src/lib/people/people.ts`). */
import { cancelInvite } from '@/lib/people/people';
import { errorResponse, json, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    return json(await cancelInvite(await requestCtx(request), (await params).id));
  } catch (error) {
    return errorResponse(error);
  }
}
