/** `POST /api/auth/forgot` — `{ email }`: manda uma senha nova por email. A resposta não diz se o email existe (etapa 8b). */
import { doorCtx, requestFrom } from '@/lib/auth/local-http';
import { forgotPassword } from '@/lib/people/people';
import { errorResponse, json, readJson } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  try {
    return json(forgotPassword(doorCtx(request), await readJson(request), requestFrom(request).address));
  } catch (error) {
    return errorResponse(error);
  }
}
