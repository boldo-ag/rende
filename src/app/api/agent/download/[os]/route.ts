/**
 * `GET /api/agent/download/:os` — o executável do agente (marco 6), para quem tem token de máquina
 * (`Authorization: Bearer rende_m_…`). É por aqui que o script de instalação da torre baixa e
 * atualiza o agente. Os arquivos: `src/lib/agent/download.ts`.
 */
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';

import { agentFile } from '@/lib/agent/download';
import { agentCtx } from '@/lib/agent/request';
import { errorResponse } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ os: string }> }): Promise<Response> {
  try {
    await agentCtx(request);
    const file = await agentFile((await params).os);
    const body = Readable.toWeb(createReadStream(file.path)) as ReadableStream<Uint8Array>;
    return new Response(body, {
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(file.bytes),
        'Content-Disposition': `attachment; filename="${file.name}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
