/** `POST /api/auth/password` — `{ current, password }`: troca a própria senha (`src/lib/auth/local.ts`, etapa 8b). */
import { changePassword } from '@/lib/auth/local';
import { requestFrom, signedIn } from '@/lib/auth/local-http';
import { errorResponse, readJson, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  try {
    return signedIn(await changePassword(await requestCtx(request), await readJson(request), requestFrom(request)));
  } catch (error) {
    return errorResponse(error);
  }
}
