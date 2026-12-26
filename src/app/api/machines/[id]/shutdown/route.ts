/**
 * `POST /api/machines/:id/shutdown` — "Shut down" de uma máquina na nuvem (marco 11): ela para de pegar
 * tarefa, o agente devolve a licença da Maxon e o worker apaga a VM. Só admin.
 */
import { shutDownCloudMachine } from '@/lib/cloud/vms';
import { errorResponse, json, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const ctx = await requestCtx(request);
    return json(await shutDownCloudMachine(ctx, { machineId: (await params).id }));
  } catch (error) {
    return errorResponse(error);
  }
}
