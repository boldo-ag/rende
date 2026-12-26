/** `POST /api/people/invites` — `{ email, role, name? }`: convida; o link vem na resposta. Só admin, no login próprio (`src/lib/people/people.ts`). */
import { invitePerson } from '@/lib/people/people';
import { errorResponse, json, readJson, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  try {
    return json(await invitePerson(await requestCtx(request), await readJson(request)), 201);
  } catch (error) {
    return errorResponse(error);
  }
}
