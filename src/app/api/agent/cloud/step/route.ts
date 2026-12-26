/**
 * `POST /api/agent/cloud/step` — `{ step, message }`: a VM da nuvem avisa o passo da subida
 * (`installing`, `licensing`, `starting`, `failed`), com o token da máquina (marco 11). Quem chama é o
 * script de `src/lib/cloud/setup-script.ts`, antes de o agente existir.
 */
import { agentCtx } from '@/lib/agent/request';
import { cloudStep } from '@/lib/cloud/vms';
import { errorResponse, json, readJson } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  try {
    const ctx = await agentCtx(request);
    return json(await cloudStep(ctx, await readJson(request)));
  } catch (error) {
    return errorResponse(error);
  }
}
