/**
 * `POST /api/machines` — `{ name, kind }`: "Add machine". Só admin. Devolve o token UMA vez.
 * (`src/lib/machines/commands.ts`)
 */
import { createMachine } from '@/lib/machines/commands';
import { errorResponse, json, readJson, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  try {
    const ctx = await requestCtx(request);
    return json(await createMachine(ctx, await readJson(request)), 201);
  } catch (error) {
    return errorResponse(error);
  }
}
