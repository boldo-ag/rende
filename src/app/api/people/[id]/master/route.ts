/** `POST /api/people/:id/master` — passa a conta master para esta pessoa. Só admin, no login próprio (`src/lib/people/people.ts`). */
import { handOverMaster } from '@/lib/people/people';
import { errorResponse, json, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    return json(await handOverMaster(await requestCtx(request), (await params).id));
  } catch (error) {
    return errorResponse(error);
  }
}
