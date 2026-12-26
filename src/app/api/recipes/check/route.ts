/** `POST /api/recipes/check` — `{ yaml }`: confere o texto do editor, sem salvar. Só admin (`src/lib/recipes/settings.ts`). */
import { checkRecipe } from '@/lib/recipes/settings';
import { errorResponse, json, readJson, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  try {
    return json(await checkRecipe(await requestCtx(request), await readJson(request)));
  } catch (error) {
    return errorResponse(error);
  }
}
