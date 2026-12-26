/** `PATCH /api/people/:id` — `{ role?, off? }`: o papel e o liga/desliga. Só admin, no login próprio (`src/lib/people/people.ts`). */
import { changePerson } from '@/lib/people/people';
import { errorResponse, json, readJson, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    return json(await changePerson(await requestCtx(request), (await params).id, await readJson(request)));
  } catch (error) {
    return errorResponse(error);
  }
}
