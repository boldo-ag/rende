/**
 * `GET /api/reports/machines?month=2026-10` — o CSV do relatório das máquinas (marco 7): uma linha por
 * máquina × job do mês. O admin, de todas as máquinas; quem aluga, das dele (`src/lib/reports/machines.ts`).
 */
import { machineReport, reportCsv } from '@/lib/reports/machines';
import { errorResponse, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  try {
    const ctx = await requestCtx(request);
    const month = new URL(request.url).searchParams.get('month') ?? undefined;
    const report = await machineReport(ctx, { month });
    return new Response(reportCsv(report), {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="rende-machines-${report.month.key}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
