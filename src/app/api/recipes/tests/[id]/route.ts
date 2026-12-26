/** `GET /api/recipes/tests/:id` — onde o teste está e o que ele achou. Só admin (`src/lib/recipes/tests.ts`). */
import { getRecipeTest } from '@/lib/recipes/tests';
import { errorResponse, json, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    return json(await getRecipeTest(await requestCtx(request), (await params).id));
  } catch (error) {
    return errorResponse(error);
  }
}
