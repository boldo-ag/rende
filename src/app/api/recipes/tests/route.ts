/** `POST /api/recipes/tests` — `{ yaml, machine, job?, frame? }`: manda um teste para uma máquina. Só admin (`src/lib/recipes/tests.ts`). */
import { startRecipeTest } from '@/lib/recipes/tests';
import { errorResponse, json, readJson, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  try {
    return json(await startRecipeTest(await requestCtx(request), await readJson(request)), 201);
  } catch (error) {
    return errorResponse(error);
  }
}
