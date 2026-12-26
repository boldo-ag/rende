/**
 * `GET /install/cloud/:código` — o script que monta a VM da nuvem (marco 11), para o comando de início
 * que o Rende deu à nuvem. Público, mas o código vale uma vez e por 30 min, e só para a VM que ainda
 * está nascendo: o script traz o token da máquina e o login da Maxon. Código que não vale: 404.
 * (`src/lib/cloud/vms.ts`, `cloudSetupFor`; o texto em `src/lib/cloud/setup-script.ts`)
 */
import { cloudSetupFor } from '@/lib/cloud/vms';
import { systemCtx } from '@/lib/request-ctx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ code: string }> }): Promise<Response> {
  const script = await cloudSetupFor(systemCtx('install.cloud', request), (await params).code);
  if (script === null) return new Response('echo "Rende: this setup link is not valid (used, expired or unknown)."\n', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
  return new Response(script, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
}
