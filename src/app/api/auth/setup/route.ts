/** `POST /api/auth/setup` — `{ code, company, name, email, password }`: a conta master (`src/lib/auth/local.ts`, etapa 8b). Com a Conta ligada, 404. */
import { setUpFarm } from '@/lib/auth/local';
import { doorCtx, requestFrom, signedIn } from '@/lib/auth/local-http';
import { errorResponse, readJson } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  try {
    return signedIn(await setUpFarm(doorCtx(request), await readJson(request), requestFrom(request)));
  } catch (error) {
    return errorResponse(error);
  }
}
