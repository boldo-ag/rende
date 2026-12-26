/**
 * `GET /api/machines/cloud?provider=massed` — o que o "Add machine › Cloud" mostra: os provedores, as placas
 * do escolhido (sem `provider`, o padrão) com o preço e o estoque de agora, o nome sugerido e o teto (marco 11).
 * Só admin.
 *
 * `POST /api/machines/cloud` — `{ name, product, provider, idleShutdown, recipes }`: liga uma máquina na nuvem. Só admin.
 * Devolve `{ machineId, vmId, name }`; o andamento é `GET /api/machines/cloud/:vmId`.
 * (`src/lib/cloud/vms.ts`)
 */
import { cloudsFromEnv } from '@/lib/cloud/env';
import { addCloudMachine, cloudOptions } from '@/lib/cloud/vms';
import { errorResponse, json, readJson, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  try {
    const ctx = await requestCtx(request);
    return json(await cloudOptions(ctx, cloudsFromEnv(), process.env, new URL(request.url).searchParams.get('provider')));
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const ctx = await requestCtx(request);
    return json(await addCloudMachine(ctx, cloudsFromEnv(), await readJson(request)), 201);
  } catch (error) {
    return errorResponse(error);
  }
}
