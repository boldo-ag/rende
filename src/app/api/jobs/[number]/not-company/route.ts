/**
 * `POST /api/jobs/:number/not-company` — "Not Acme work" (marco 7): na auditoria do fim do mês, o admin
 * marca que o job "da empresa" de quem aluga máquinas era trabalho dele. O job vira pessoal e sai do
 * pagamento (`src/lib/jobs/commands.ts`).
 */
import { markNotCompanyWork } from '@/lib/jobs/commands';
import { errorResponse, json, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: { params: Promise<{ number: string }> }): Promise<Response> {
  try {
    const ctx = await requestCtx(request);
    return json(await markNotCompanyWork(ctx, await params));
  } catch (error) {
    return errorResponse(error);
  }
}
