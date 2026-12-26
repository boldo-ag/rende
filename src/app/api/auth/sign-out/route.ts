/** `POST /api/auth/sign-out` — o formulário do "Sign out" no login próprio: apaga a sessão e volta para a porta (etapa 8b). */
import { signedOut } from '@/lib/auth/local-http';
import { requirePasswordLogin } from '@/lib/auth/mode';
import { errorResponse } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  try {
    requirePasswordLogin();
    return await signedOut(request);
  } catch (error) {
    return errorResponse(error);
  }
}
