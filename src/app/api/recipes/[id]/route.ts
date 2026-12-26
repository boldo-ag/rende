/** `PATCH /api/recipes/:id` — `{ access }`: quem pode usar (`OFF`, `ADMINS`, `EVERYONE`). Só admin (`src/lib/recipes/manage.ts`). */
import { setRecipeAccess } from '@/lib/recipes/manage';
import { errorResponse, json, readJson, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const body = (await readJson(request)) as { access?: unknown } | null;
    return json(await setRecipeAccess(await requestCtx(request), { recipe: (await params).id, access: body?.access }));
  } catch (error) {
    return errorResponse(error);
  }
}
