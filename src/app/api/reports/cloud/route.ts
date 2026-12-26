/**
 * `GET /api/reports/cloud?month=2026-10&provider=all` — o CSV do custo da nuvem: uma linha por VM do mês.
 * Só o admin (`src/lib/reports/cloud.ts`).
 */
import { cloudCsv, cloudReport } from '@/lib/reports/cloud';
import { errorResponse, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  try {
    const ctx = await requestCtx(request);
    const params = new URL(request.url).searchParams;
    const report = await cloudReport(ctx, { month: params.get('month') ?? undefined, provider: params.get('provider') ?? undefined });
    return new Response(cloudCsv(report), {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="rende-cloud-${report.month.key}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
