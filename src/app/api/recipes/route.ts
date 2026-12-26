/** `POST /api/recipes` — `{ yaml }`: salva uma receita nova (desligada) ou uma versão nova. Só admin (`src/lib/recipes/manage.ts`). */
import { saveRecipe } from '@/lib/recipes/manage';
import { errorResponse, json, readJson, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  try {
    return json(await saveRecipe(await requestCtx(request), await readJson(request)), 201);
  } catch (error) {
    return errorResponse(error);
  }
}
