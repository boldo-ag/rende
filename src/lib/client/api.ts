/**
 * O cliente HTTP do navegador — a outra ponta de `src/lib/server/api.ts` (o desenho do
 * `src/lib/client/api.ts` de outro app nosso, sem o cabeçalho do app desktop).
 *
 * POR QUE A MENSAGEM DE ERRO VEM DO SERVIDOR, E NÃO DAQUI
 * `src/lib/errors.ts` já responde `{ code, message, hint }` em INGLÊS e acionável. Reescrever esse
 * texto no cliente produziria duas frases para a mesma falha, e a que a pessoa vê seria sempre a
 * mais pobre das duas. Aqui só se lê o que veio e se junta `message` com `hint`.
 *
 * A trava de origem (`src/proxy.ts`) não pede nada daqui: o `fetch` do navegador já manda o
 * `Origin` da página, que é o do próprio Rende.
 */

import type { AddedCloudMachine, CloudOptions, CloudProgress } from '@/lib/cloud/vms';
import type { DraftView, SendDraftInput } from '@/lib/jobs/draft';
import type { JobAction } from '@/lib/jobs/status';
import type { GivenLink } from '@/lib/people/people';
import type { SavedRecipe } from '@/lib/recipes/manage';
import type { RecipeCheck } from '@/lib/recipes/settings';
import type { RecipeTestView, StartedTest } from '@/lib/recipes/tests';

/** O corpo de erro da API, como ele chega no wire (`ErrorBody` de `src/lib/errors.ts`). */
interface ApiErrorPayload {
  error?: { code?: unknown; message?: unknown; hint?: unknown };
}

/** O erro de uma resposta não-2xx: a frase do servidor, o código e o status. */
export class ApiRequestError extends Error {
  readonly code: string | null;
  readonly status: number;

  constructor(message: string, payload: unknown, status: number) {
    super(message);
    this.name = 'ApiRequestError';
    const code = (payload as ApiErrorPayload | null)?.error?.code;
    this.code = typeof code === 'string' ? code : null;
    this.status = status;
  }
}

/** `message` + `hint`, quando os dois vierem. É o texto que a pessoa lê. */
function readErrorMessage(payload: unknown, fallback: string): string {
  const error = (payload as ApiErrorPayload | null)?.error;
  const message = error?.message;
  if (typeof message !== 'string' || message.length === 0) return fallback;
  return typeof error?.hint === 'string' && error.hint.length > 0 ? `${message} ${error.hint}` : message;
}

/** JSON nos dois sentidos. Estoura `ApiRequestError` com o texto do servidor fora do 2xx. */
async function sendJson<T>(method: 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, body === undefined ? { method } : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new ApiRequestError(readErrorMessage(payload, 'The request failed. Try again.'), payload, response.status);
  // O cast transcreve o contrato do endpoint, que é o mesmo do comando em `src/lib`.
  return payload as T;
}

/** GET com JSON de volta (o rascunho que a tela de envio acompanha). */
export async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(path, { headers: { accept: 'application/json' }, cache: 'no-store' });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new ApiRequestError(readErrorMessage(payload, 'The request failed. Try again.'), payload, response.status);
  return payload as T;
}

export function postJson<T>(path: string, body: unknown): Promise<T> {
  return sendJson<T>('POST', path, body);
}

export function patchJson<T>(path: string, body: unknown): Promise<T> {
  return sendJson<T>('PATCH', path, body);
}

// ─────────────────────────────── Jobs ───────────────────────────────

/** Mandar, pausar, retomar, cancelar ou repetir as falhas (`POST /api/jobs/12/pause`). */
export function runJobAction(number: number, action: JobAction): Promise<{ number: number; status: string }> {
  return postJson(`/api/jobs/${number}/${action}`, {});
}

/** Pedir a entrega no Drive (`POST /api/jobs/12/deliver`): o worker zipa e sobe. */
export function requestDelivery(number: number): Promise<{ number: number; result: string }> {
  return postJson(`/api/jobs/${number}/deliver`, {});
}

export function setJobPriority(number: number, priority: number): Promise<{ priority: number }> {
  return patchJson(`/api/jobs/${number}`, { priority });
}

/** "Render again" (`POST /api/jobs/12/again`): o número do job novo. */
export function renderJobAgain(number: number, body: { name: string; frames: string; priority: number; recipe?: string }): Promise<{ number: number; status: string; from: number }> {
  return postJson(`/api/jobs/${number}/again`, body);
}

/** "Not Acme work" (marco 7): o job da empresa de um locador vira pessoal e sai do pagamento. */
export function markNotCompanyWork(number: number): Promise<{ number: number; status: string }> {
  return postJson(`/api/jobs/${number}/not-company`, {});
}

/** Apagar o job parado (`DELETE /api/jobs/12`), com os frames dele no R2. */
export function deleteJob(number: number): Promise<{ number: number; files: number }> {
  return sendJson('DELETE', `/api/jobs/${number}`);
}

/** O rascunho que nasceu do envio (o probe, os takes, o bloqueio). */
export function getJobDraft(number: number): Promise<DraftView> {
  return getJson(`/api/jobs/${number}/draft`);
}

/** "Render": grava o formulário no rascunho e manda para a farm. */
export function sendJobDraft(number: number, body: Omit<SendDraftInput, 'number'>): Promise<{ number: number; status: string; jobs: number[] }> {
  return postJson(`/api/jobs/${number}/draft`, body);
}

// ─────────────────────────────── Máquinas ───────────────────────────────

/** O token aparece só nesta resposta. A tela mostra uma vez e esquece. */
export interface TokenReply {
  token: string;
  prefix: string;
}

export function addMachine(name: string, kind: string): Promise<TokenReply & { machine: { id: string; name: string } }> {
  return postJson('/api/machines', { name: name.trim(), kind });
}

export function setMachineEnabled(id: string, enabled: boolean): Promise<{ id: string; enabled: boolean }> {
  return patchJson(`/api/machines/${id}`, { enabled });
}

/** Um switch da máquina (marco 7): "Takes jobs" ou "Acme available". Desligar para no fim do frame. */
export function setMachineSwitch(id: string, name: 'takesJobs' | 'companyAvailable', value: boolean): Promise<{ id: string; value: boolean; stopping: number }> {
  return patchJson(`/api/machines/${id}`, { switch: name, value });
}

/** O switch de um renderizador na máquina (21/12/2026, só admin): ela pega tarefa de job com a receita. */
export function setMachineRecipe(id: string, recipe: string, value: boolean): Promise<{ id: string; recipeId: string; enabled: boolean }> {
  return patchJson(`/api/machines/${id}`, { recipe, value });
}

/** Apagar a máquina (só admin). A que tem histórico só sai da tela. */
export function removeMachine(id: string): Promise<{ id: string; removed: 'deleted' | 'archived' }> {
  return sendJson('DELETE', `/api/machines/${id}`);
}

/** De quem é a máquina e quanto a empresa paga por placa por hora (marco 7, só admin). */
export function setMachineLessor(id: string, ownerId: string | null, gpuHourRate: number | null): Promise<{ id: string }> {
  return patchJson(`/api/machines/${id}`, { ownerId, gpuHourRate });
}

/** "Update agent" (marco 8, só admin): o agente para na hora, baixa a versão nova e reinicia. */
export function requestAgentUpdate(id: string): Promise<{ id: string }> {
  return postJson(`/api/machines/${id}/update-agent`, {});
}

/** "Restart machine", "Clean cache" e "Show agent log" (marco 9, só admin). */
export function requestMachineMaintenance(id: string, action: 'restart' | 'clean' | 'log'): Promise<{ id: string }> {
  return postJson(`/api/machines/${id}/maintenance`, { action });
}

/** O que o "Add machine › Cloud" mostra: os provedores, as placas de um deles com o preço e o estoque, o nome sugerido, o teto (marco 11). */
export function getCloudOptions(provider: string | null = null): Promise<CloudOptions> {
  return getJson(provider === null ? '/api/machines/cloud' : `/api/machines/cloud?provider=${encodeURIComponent(provider)}`);
}

/** Liga uma máquina na nuvem (só admin): a nuvem cria a VM, e ela se monta sozinha. */
export function addCloudMachine(body: { name: string; product: string; provider: string | null; idleShutdown: boolean; recipes: readonly string[] }): Promise<AddedCloudMachine> {
  return postJson('/api/machines/cloud', { ...body, name: body.name.trim() });
}

/** O andamento da subida (e do desligar) de uma VM, para o diálogo que pergunta a cada 3 s. */
export function getCloudProgress(vmId: string): Promise<CloudProgress> {
  return getJson(`/api/machines/cloud/${encodeURIComponent(vmId)}`);
}

/** "Shut down" da máquina da nuvem: devolve a licença e apaga a VM. */
export function shutDownMachine(id: string): Promise<{ id: string; status: string }> {
  return postJson(`/api/machines/${id}/shutdown`, {});
}

export function newMachineToken(id: string): Promise<TokenReply> {
  return postJson(`/api/machines/${id}/token`, {});
}

// ─────────────────────────────── O MCP (16/10/2026) ───────────────────────────────

/** Um token pessoal do MCP: aparece só nesta resposta. */
export function createApiToken(name: string): Promise<{ id: string; token: string; prefix: string }> {
  return postJson('/api/tokens', { name: name.trim() });
}

export function revokeApiToken(id: string): Promise<{ id: string }> {
  return sendJson('DELETE', `/api/tokens/${encodeURIComponent(id)}`);
}

/** Texto de um `catch` desconhecido, sem deixar `[object Object]` chegar na tela. */
/** O projeto do Planner do job (marco 12): o código, ou `null`. */
export function setJobProject(number: number, plannerProject: string | null): Promise<{ number: number; plannerProject: string | null }> {
  return patchJson(`/api/jobs/${number}`, { plannerProject });
}

/** Os alertas da farm (marco 12): ver, dispensar, adiar 2 h, usar uma sugestão. */
export function alertAction(id: string, action: 'seen' | 'dismiss' | 'snooze' | 'apply', suggestion?: string): Promise<{ ok: true; done?: string }> {
  return postJson(`/api/alerts/${encodeURIComponent(id)}/${action}`, suggestion === undefined ? {} : { suggestion });
}

export function markAllAlertsSeen(): Promise<{ seen: number }> {
  return postJson('/api/alerts/seen', {});
}

export function messageOf(caught: unknown, fallback = 'Something went wrong. Try again.'): string {
  return caught instanceof Error && caught.message.length > 0 ? caught.message : fallback;
}

// ─────────────────────────────── As receitas (Settings › Renderers, etapa 7) ───────────────────────────────

/** Confere o texto do editor, sem salvar. */
export function checkRecipe(yaml: string): Promise<RecipeCheck> {
  return postJson('/api/recipes/check', { yaml });
}

/** Salva o texto: uma receita nova (desligada) ou uma versão nova. */
export function saveRecipe(yaml: string): Promise<SavedRecipe> {
  return postJson('/api/recipes', { yaml });
}

/** Quem pode mandar job com a receita. */
export function setRecipeAccess(id: string, access: 'OFF' | 'ADMINS' | 'EVERYONE'): Promise<{ id: string; access: string; was: string }> {
  return patchJson(`/api/recipes/${encodeURIComponent(id)}`, { access });
}

/** "Test on a machine": sem job, ela só procura o programa. */
export function startRecipeTest(body: { yaml: string; machine: string; job?: number; frame?: number }): Promise<StartedTest> {
  return postJson('/api/recipes/tests', body);
}

export function getRecipeTest(id: string): Promise<RecipeTestView> {
  return getJson(`/api/recipes/tests/${encodeURIComponent(id)}`);
}

// ─────────────────────────────── O login próprio (etapa 8b) ───────────────────────────────

/** As portas que abrem a sessão: o cookie vem na resposta, e a tela só recarrega. */
export function openDoor(door: 'sign-in' | 'setup' | 'accept' | 'password', body: Readonly<Record<string, string | undefined>>): Promise<{ ok: true }> {
  return postJson(`/api/auth/${door}`, body);
}

export function askNewPassword(email: string): Promise<{ ok: true }> {
  return postJson('/api/auth/forgot', { email });
}

export function invitePerson(body: { email: string; role: string; name: string | null }): Promise<GivenLink> {
  return postJson('/api/people/invites', body);
}

export function cancelInvite(id: string): Promise<{ id: string }> {
  return sendJson('DELETE', `/api/people/invites/${encodeURIComponent(id)}`);
}

export function changePerson(id: string, body: { role?: string; off?: boolean }): Promise<{ id: string }> {
  return patchJson(`/api/people/${encodeURIComponent(id)}`, body);
}

export function givePasswordLink(id: string): Promise<GivenLink> {
  return postJson(`/api/people/${encodeURIComponent(id)}/password-link`, {});
}

export function handOverMaster(id: string): Promise<{ id: string }> {
  return postJson(`/api/people/${encodeURIComponent(id)}/master`, {});
}
