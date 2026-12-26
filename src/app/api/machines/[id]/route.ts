/**
 * `PATCH /api/machines/:id` — o que a tela de Machines muda numa máquina:
 *   - `{ switch, value }` — os switches (marco 7): `takesJobs` ou `companyAvailable`. O dono nas máquinas
 *     dele; o admin no "Takes jobs" de todas e no "Acme available" para desligar.
 *   - `{ enabled }` — o "Takes jobs" pelo nome de antes.
 *   - `{ ownerId, gpuHourRate }` — de quem é a máquina e quanto a empresa paga por placa (só admin).
 *   - `{ recipe, value }` — a máquina pega tarefa de job com o renderizador (21/12/2026, só admin).
 *
 * `DELETE /api/machines/:id` — apagar (só admin, sem tarefa rodando; a que tem histórico só sai da
 * tela, `removeMachine`).
 */
import { removeMachine, setMachineEnabled, setMachineLessor, setMachineRecipe, setMachineSwitch } from '@/lib/machines/commands';
import { errorResponse, json, readJson, requestCtx } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const ctx = await requestCtx(request);
    const body = (await readJson(request)) as Record<string, unknown>;
    const machineId = (await params).id;
    if ('switch' in body) return json(await setMachineSwitch(ctx, { ...body, machineId }));
    if ('ownerId' in body || 'gpuHourRate' in body) return json(await setMachineLessor(ctx, { ...body, machineId }));
    if ('recipe' in body) return json(await setMachineRecipe(ctx, { recipeId: body['recipe'], value: body['value'], machineId }));
    return json(await setMachineEnabled(ctx, { ...body, machineId }));
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const ctx = await requestCtx(request);
    return json(await removeMachine(ctx, { machineId: (await params).id }));
  } catch (error) {
    return errorResponse(error);
  }
}
