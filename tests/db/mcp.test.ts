/**
 * O MCP DO RENDE (16/10/2026) no banco de verdade (`npm run test:db`): pedidos JSON-RPC de verdade na porta HTTP
 * (`handleMcpRequest`) — sem token, token ruim, origem estranha; o token pessoal (criar, usar, revogar); as
 * ferramentas de ler e de mexer, com o papel de quem chama.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createApiToken, listApiTokens, revokeApiToken } from '@/lib/auth/api-token';
import { handleMcpRequest } from '@/lib/mcp/http';
import type { ContaNoConector } from '@/lib/mcp/caller';
import { TOOL_NAMES } from '@/lib/mcp/tools';

import { makeJob, makeUser, openDb, resetDb, T0, userCtx, type UserActor } from './support';

const db = openDb();
let admin: UserActor;
let ana: UserActor;
let bia: UserActor;
let adminToken: string;
let anaToken: string;

beforeEach(async () => {
  await resetDb(db);
  admin = await makeUser(db, 'admin@example.com', 'ADMIN');
  ana = await makeUser(db, 'ana@example.com', 'ARTIST');
  bia = await makeUser(db, 'bia@example.com', 'ARTIST');
  adminToken = (await createApiToken(userCtx(db, admin), { name: 'Claude Code' })).token;
  anaToken = (await createApiToken(userCtx(db, ana), { name: 'Claude Code' })).token;
});

afterAll(async () => {
  await db.$disconnect();
});

let nextId = 1;

function rpc(token: string | null, method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}): Request {
  return new Request('https://render.example.com/api/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18', ...(token === null ? {} : { authorization: `Bearer ${token}` }), ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
  });
}

/** Sem a Conta: só o token pessoal. */
const NO_CONTA: ContaNoConector = { config: () => null, conferir: () => Promise.reject(new Error('not used')) };

async function call(token: string, tool: string, args: Record<string, unknown> = {}, conta: ContaNoConector = NO_CONTA): Promise<{ isError: boolean; text: string }> {
  const response = await handleMcpRequest(rpc(token, 'tools/call', { name: tool, arguments: args }), { db, conta, now: T0 });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { result?: { isError?: boolean; content: Array<{ text: string }> }; error?: { message: string } };
  if (body.error !== undefined) return { isError: true, text: body.error.message };
  return { isError: body.result?.isError === true, text: body.result?.content[0]?.text ?? '' };
}

describe('the door', () => {
  it('asks for a token, refuses a bad one and a foreign web page', async () => {
    const none = await handleMcpRequest(rpc(null, 'tools/list'), { db, conta: NO_CONTA });
    expect(none.status).toBe(401);
    expect(none.headers.get('www-authenticate')).toContain('Bearer');
    const bad = await handleMcpRequest(rpc('rende_p_nope', 'tools/list'), { db, conta: NO_CONTA });
    expect([bad.status, bad.headers.get('www-authenticate')]).toEqual([401, 'Bearer error="invalid_token", error_description="The Authorization header does not carry a Rende token (rende_p_...)."']);
    const foreign = await handleMcpRequest(rpc(adminToken, 'tools/list', {}, { origin: 'https://evil.example' }), { db, conta: NO_CONTA });
    expect(foreign.status).toBe(403);
    const get = await handleMcpRequest(new Request('https://render.example.com/api/mcp'), { db, conta: NO_CONTA });
    expect(get.status).toBe(405);
  });

  it('lists the twelve tools', async () => {
    const response = await handleMcpRequest(rpc(adminToken, 'tools/list'), { db, conta: NO_CONTA });
    const body = (await response.json()) as { result: { tools: Array<{ name: string }> } };
    expect(body.result.tools.map((tool) => tool.name).sort()).toEqual([...TOOL_NAMES].sort());
    expect(TOOL_NAMES).toHaveLength(21);
  });

  it('refuses a request too big, and a call with too many items, but takes the biggest recipe', async () => {
    const big = await handleMcpRequest(rpc(adminToken, 'tools/call', { name: 'whoami', arguments: { pad: 'x'.repeat(1024 * 1024) } }), { db, conta: NO_CONTA });
    expect(big.status).toBe(413);
    const many = await call(adminToken, 'turn_on_cloud_machine', { renderers: Array.from({ length: 5000 }, () => 1) });
    expect(many.isError).toBe(true);
    expect(many.text.length).toBeLessThan(1000);
    const recipe = await call(adminToken, 'save_recipe', { yaml: `# ${'x'.repeat(199_000)}` });
    expect(recipe.isError).toBe(true);
    expect(recipe.text).not.toMatch(/too (large|many)|limit/iu);
  });

  it('a personal token is its owner, shows in the list, and stops working when revoked', async () => {
    expect(JSON.parse((await call(anaToken, 'whoami')).text)).toEqual({ email: 'ana@example.com', role: 'ARTIST' });
    const mine = await listApiTokens(userCtx(db, ana));
    expect(mine.map((row) => [row.name, row.prefix.startsWith('rende_p_')])).toEqual([['Claude Code', true]]);
    await revokeApiToken(userCtx(db, ana), { id: mine[0]?.id ?? '' });
    const revoked = await handleMcpRequest(rpc(anaToken, 'tools/list'), { db, conta: NO_CONTA });
    expect(revoked.status).toBe(401);
    // A Bia não revoga o token da Ana.
    const adminRow = (await listApiTokens(userCtx(db, admin)))[0];
    await expect(revokeApiToken(userCtx(db, bia), { id: adminRow?.id ?? '' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('the tools', () => {
  it('lists the active jobs, shows one, and acts with the role of the caller', async () => {
    const job = await makeJob(userCtx(db, ana, T0), { name: 'Harbor SH05', frames: '1-20', submit: true });
    const other = await makeJob(userCtx(db, bia, T0), { name: 'Comet SC07', frames: '1-10', submit: true });
    const list = JSON.parse((await call(anaToken, 'list_jobs', { q: 'harbor' })).text) as { jobs: Array<{ number: number; status: string }> };
    expect(list.jobs.map((row) => row.number)).toEqual([job.number]);
    const detail = JSON.parse((await call(anaToken, 'get_job', { number: job.number })).text) as { name: string; frameCount: number; canDo: { pause: boolean } };
    expect([detail.name, detail.frameCount, detail.canDo.pause]).toEqual(['Harbor SH05', 20, true]);

    expect(JSON.parse((await call(anaToken, 'pause_job', { number: job.number })).text)).toMatchObject({ number: job.number, status: 'PAUSED' });
    expect(JSON.parse((await call(anaToken, 'resume_job', { number: job.number })).text)).toMatchObject({ status: 'QUEUED' });
    // O job da Bia não é dela.
    expect(await call(anaToken, 'pause_job', { number: other.number })).toMatchObject({ isError: true });
    expect(JSON.parse((await call(adminToken, 'set_job_priority', { number: other.number, priority: 90 })).text)).toMatchObject({ priority: 90 });
    expect(await call(anaToken, 'render_again', { number: job.number })).toEqual({ isError: true, text: `Job #${job.number} has no scene in the farm storage.` });
    await db.job.update({ where: { id: job.id }, data: { sceneKey: 'cenas/abc/harbor.c4d' } });
    const again = JSON.parse((await call(anaToken, 'render_again', { number: job.number, frames: '5-8' })).text) as { number: number; from: number };
    expect(again.from).toBe(job.number);
    expect(await db.job.findUniqueOrThrow({ where: { number: again.number } })).toMatchObject({ frameList: '5-8', frameCount: 4 });
    expect(await call(anaToken, 'get_job', { number: 9999 })).toEqual({ isError: true, text: 'Job "#9999" not found. list_jobs shows the jobs you can see.' });
  });

  it('the cloud is for admins, and says why it cannot', async () => {
    expect(await call(anaToken, 'turn_on_cloud_machine', { gpu: 'RTX 6000 Ada' })).toMatchObject({ isError: true });
    expect(await call(anaToken, 'cloud_options')).toMatchObject({ isError: true });
    // O teste não tem SHADEFORM_API_KEY: o admin ouve o motivo.
    const off = await call(adminToken, 'turn_on_cloud_machine', { gpu: 'RTX 6000 Ada', gpus: 4 });
    expect(off.isError).toBe(true);
    expect(off.text).toContain('SHADEFORM_API_KEY');
    expect(JSON.parse((await call(adminToken, 'list_machines')).text)).toEqual({ machines: [] });
  });

  it('the cloud costs are for admins: what each VM cost this month', async () => {
    const machine = await db.machine.create({ data: { name: 'CLOUD-01', kind: 'CLOUD', gpuCount: 4, renderLanes: 4 }, select: { id: true } });
    const start = new Date('2026-10-12T08:00:00Z');
    await db.cloudVm.create({
      data: { machineId: machine.id, provider: 'massed', product: 'gpu_4x_6000_ada', label: '4× RTX 6000 Ada', gpuCount: 4, centsPerHour: 316, status: 'OFF', createdAt: start, stepAt: start, readyAt: new Date(start.getTime() + 6 * 60_000), terminatedAt: new Date(start.getTime() + 2 * 3_600_000) },
    });
    expect(await call(anaToken, 'cloud_costs')).toEqual({ isError: true, text: 'Only admins see the cloud costs.' });
    const out = JSON.parse((await call(adminToken, 'cloud_costs', { month: '2026-10' })).text) as { month: string; totals: { costUsd: number; vms: number; neverRenderedVms: number }; vms: Array<{ machine: string; costUsd: number; setupMinutes: number }> };
    expect([out.month, out.totals.costUsd, out.totals.vms, out.totals.neverRenderedVms]).toEqual(['2026-10', 6.32, 1, 1]);
    expect(out.vms).toMatchObject([{ machine: 'CLOUD-01', costUsd: 6.32, setupMinutes: 6 }]);
  });
});

describe('the recipe tools (21/12/2026)', () => {
  it('the guide comes as plain text, the list for everyone, the test only for admins', async () => {
    const guide = await call(anaToken, 'recipe_guide');
    expect(guide.isError).toBe(false);
    expect(guide.text.startsWith('# Rende renderer recipes')).toBe(true);
    expect(guide.text).toContain('{out_base}');
    const list = await call(anaToken, 'list_recipes');
    expect((JSON.parse(list.text) as { recipes: Array<{ id: string }> }).recipes.map((row) => row.id)).toEqual(['c4d-redshift']);
    const refused = await call(anaToken, 'test_recipe', { yaml: 'id: x\n', machine: 'TOWER' });
    expect(refused).toMatchObject({ isError: true });
    expect(refused.text).toContain('Only an admin');
    const missing = await call(adminToken, 'test_result', { id: 'nope' });
    expect(missing).toMatchObject({ isError: true });
  });
});
