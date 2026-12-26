/**
 * A MÁQUINA NA NUVEM PELO PAINEL (marco 11) no banco de verdade (`npm run test:db`), com uma Massed de
 * mentira: ligar (o estoque, o teto, o nome), o script que vale uma vez, os passos, o `hello` que deixa
 * pronta, desligar (parada há 30 min ou pelo admin; o agente devolve a licença; a VM é apagada), o que
 * dá errado (a falha da VM, a subida parada, a licença que não volta) e o custo.
 */
import { linuxRendererList, linuxRendererScript } from '@/lib/agent/renderers';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { claim, hello, status } from '@/lib/agent/api';
import type { AgentCtx } from '@/lib/agent/context';
import { addCloudMachine, cloudOptions, cloudProgress, cloudSetupFor, cloudStep, cloudSummary, cloudTick, markCloudAlerted, shutDownCloudMachine } from '@/lib/cloud/vms';
import { ForbiddenError } from '@/lib/errors';
import { requestYields } from '@/lib/jobs/preempt';
import { removeMachine } from '@/lib/machines/commands';
import { listMachines } from '@/lib/machines/read';
import { readRecipeFiles } from '@/lib/recipes/files';
import { syncBuiltInRecipes } from '@/lib/recipes/store';

import { fakeCloud, type FakeCloud } from '../support/fake-cloud';
import { at, machineCtx, makeJob, makeMachine, makeUser, openDb, resetDb, skipProbes, systemCtx, T0, userCtx, type UserActor } from './support';

const db = openDb();
const ENV = { MAXON_EMAIL: 'maxon@example.com', MAXON_PASSWORD: 'secret', AUTH_URL: 'https://render.example.com', RENDE_CLOUD_MAX_MACHINES: '2' };
const MIN = 60;
let admin: UserActor;
let ana: UserActor;
let cloud: FakeCloud;

beforeEach(async () => {
  await resetDb(db);
  admin = await makeUser(db, 'admin@example.com', 'ADMIN');
  ana = await makeUser(db, 'ana@example.com', 'ARTIST');
  cloud = fakeCloud();
});

afterAll(async () => {
  await db.$disconnect();
});

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

const TELEMETRY = { gpus: [], cpu: { model: null, cores: 4, usagePct: null }, memory: { totalMB: 1024, freeMB: 512 }, disk: { path: '/', totalBytes: null, freeBytes: null }, uptimeSeconds: 60 };
const HELLO = { os: 'linux', hostname: 'rendecloud01', agentVersion: '0.17.0', c4dVersion: '2026.4', gpuCount: 4, gpuNames: ['RTX 6000 Ada', 'RTX 6000 Ada', 'RTX 6000 Ada', 'RTX 6000 Ada'], renderLanes: 4 };

/** O código de uma linha que a VM recebeu no comando de início. */
function codeOf(command: string): string {
  const match = /\/install\/cloud\/([A-Za-z0-9_-]+)/u.exec(command);
  if (match?.[1] === undefined) throw new Error(`no setup code in: ${command}`);
  return match[1];
}

/** Liga uma máquina na nuvem e devolve o contexto do agente dela. */
async function addOne(name = 'cloud-01', seconds = 0, product = 'gpu_4x_6000_ada') {
  const added = await addCloudMachine(userCtx(db, admin, at(seconds)), { massed: cloud }, { name, product }, ENV);
  const machine = { id: added.machineId, name: added.name };
  return { added, machine, agent: (s: number): AgentCtx => machineCtx(db, machine, at(s)) };
}

async function vmOf(id: string) {
  return db.cloudVm.findUniqueOrThrow({ where: { id } });
}

describe('Add machine › Cloud', () => {
  it('shows the GPUs with the stock, a free name and the limit — or why it cannot', async () => {
    const options = await cloudOptions(userCtx(db, admin), { massed: cloud }, ENV);
    expect(options.unavailable).toBeNull();
    expect(options.models).toHaveLength(8);
    expect(options.models[0]?.sizes.find((size) => size.gpus === 4)).toMatchObject({ cents: 316, available: 2 });
    expect([options.suggestedName, options.live, options.max]).toEqual(['CLOUD-01', 0, 2]);
    expect((await cloudOptions(userCtx(db, admin), {}, ENV)).unavailable).toContain('SHADEFORM_API_KEY');
    expect((await cloudOptions(userCtx(db, admin), { massed: cloud }, {})).unavailable).toContain('MAXON_EMAIL');
    expect(await rejection(cloudOptions(userCtx(db, ana), { massed: cloud }, ENV))).toBeInstanceOf(ForbiddenError);
  });

  it('creates the machine and the VM, and gives Massed only the address and a one-time code', async () => {
    const { added, machine } = await addOne();
    expect(added.name).toBe('CLOUD-01');
    expect(await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).toMatchObject({ kind: 'CLOUD', enabled: true });
    expect(await vmOf(added.vmId)).toMatchObject({ status: 'CREATING', instanceId: 'vm-1', product: 'gpu_4x_6000_ada', label: '4× RTX 6000 Ada', gpuCount: 4, centsPerHour: 316, idleShutdown: true });
    const launch = cloud.launched[0];
    expect([launch?.product, launch?.name]).toEqual(['gpu_4x_6000_ada', 'rendecloud01']);
    expect(launch?.command).toContain('https://render.example.com/install/cloud/');
    expect(launch?.command).not.toContain('secret');
    // Nenhum token vale antes de a VM buscar o script.
    expect(await db.machineToken.count({ where: { machineId: machine.id, revokedAt: null } })).toBe(0);

    const code = codeOf(launch?.command ?? '');
    const script = await cloudSetupFor(systemCtx(db, at(MIN)), code, ENV);
    expect(script).toContain("MAXON_EMAIL='maxon@example.com'");
    expect(script).toContain("MAXON_PASSWORD='secret'");
    expect(script).toMatch(/TOKEN='rende_m_[A-Za-z0-9_-]{43}'/u);
    expect(await db.machineToken.count({ where: { machineId: machine.id, revokedAt: null } })).toBe(1);
    // Uma vez só.
    expect(await cloudSetupFor(systemCtx(db, at(2 * MIN)), code, ENV)).toBeNull();
    expect(await cloudSetupFor(systemCtx(db, at(2 * MIN)), 'x'.repeat(43), ENV)).toBeNull();
  });

  it('the setup code expires in 30 minutes', async () => {
    await addOne();
    expect(await cloudSetupFor(systemCtx(db, at(31 * MIN)), codeOf(cloud.launched[0]?.command ?? ''), ENV)).toBeNull();
  });

  it('respects the limit, the stock and the names; a failed launch leaves nothing on', async () => {
    const tower = await makeMachine(db, 'TOWER-01');
    expect(await rejection(addCloudMachine(userCtx(db, admin), { massed: cloud }, { name: tower.name, product: 'gpu_4x_6000_ada' }, ENV))).toMatchObject({ reason: 'MACHINE_NAME_TAKEN' });
    expect(await rejection(addCloudMachine(userCtx(db, admin), { massed: cloud }, { name: 'X', product: 'gpu_4x_h100' }, ENV))).toMatchObject({ reason: 'CLOUD_PRODUCT_UNKNOWN' });
    cloud.inventoryNow['gpu_4x_6000_ada'] = { cents: 316, available: 0 };
    expect(await rejection(addCloudMachine(userCtx(db, admin), { massed: cloud }, { name: 'X', product: 'gpu_4x_6000_ada' }, ENV))).toMatchObject({ reason: 'CLOUD_OUT_OF_STOCK' });

    cloud.failNextLaunch = 'Insufficient capacity';
    const failed = await rejection(addCloudMachine(userCtx(db, admin), { massed: cloud }, { name: 'CLOUD-02', product: 'gpu_1x_6000_ada' }, ENV));
    expect(failed).toMatchObject({ reason: 'CLOUD_LAUNCH_FAILED', message: 'Insufficient capacity' });
    const rita = await db.machine.findUniqueOrThrow({ where: { name: 'CLOUD-02' }, include: { cloudVms: true } });
    expect([rita.enabled, rita.cloudVms[0]?.status, rita.cloudVms[0]?.failure]).toEqual([false, 'OFF', 'Insufficient capacity']);

    await addOne('cloud-01', 0, 'gpu_1x_6000_ada');
    expect(await rejection(addCloudMachine(userCtx(db, admin), { massed: cloud }, { name: 'CLOUD-01', product: 'gpu_1x_6000_ada' }, ENV))).toMatchObject({ reason: 'CLOUD_MACHINE_ON' });
    // A que falhou volta com o mesmo nome (e conta no teto quando liga).
    await addOne('cloud-02', 0, 'gpu_1x_6000_ada');
    expect(await rejection(addCloudMachine(userCtx(db, admin), { massed: cloud }, { name: 'CLOUD-03', product: 'gpu_1x_6000_ada' }, ENV))).toMatchObject({ reason: 'CLOUD_LIMIT' });
    expect(await rejection(addCloudMachine(userCtx(db, ana), { massed: cloud }, { name: 'CLOUD-03', product: 'gpu_1x_6000_ada' }, ENV))).toBeInstanceOf(ForbiddenError);
  });
});

describe('the setup steps', () => {
  it('go forward only; the hello of the agent makes it ready; the list shows the step and the cost', async () => {
    const { added, machine, agent } = await addOne();
    await cloudStep(agent(MIN), { step: 'installing' });
    await cloudStep(agent(5 * MIN), { step: 'licensing' });
    await cloudStep(agent(5 * MIN + 1), { step: 'installing' });
    expect((await vmOf(added.vmId)).status).toBe('LICENSING');
    await cloudTick(systemCtx(db, at(5 * MIN + 2)), { massed: cloud });
    let row = (await listMachines(userCtx(db, admin, at(6 * MIN)))).rows.find((item) => item.id === machine.id);
    expect(row).toMatchObject({ kind: 'Cloud · Massed · Kansas City, MO', statusLabel: 'Setting up 3/4', tone: 'caution', doing: { jobNumber: null, label: 'Activating the license' }, gpus: '4× RTX 6000 Ada', canShutDown: true });
    expect(row?.cloud).toMatchObject({ rate: 'US$ 3.16/h', costNote: 'on for 6 min · US$ 0.32', live: true });
    // A artista não vê o custo.
    expect((await listMachines(userCtx(db, ana, at(6 * MIN)))).rows.find((item) => item.id === machine.id)?.cloud).toBeNull();

    await cloudStep(agent(6 * MIN), { step: 'starting' });
    await hello(agent(7 * MIN), HELLO);
    expect(await vmOf(added.vmId)).toMatchObject({ status: 'READY', readyAt: at(7 * MIN) });
    row = (await listMachines(userCtx(db, admin, at(7 * MIN)))).rows.find((item) => item.id === machine.id);
    expect([row?.statusLabel, row?.gpus]).toEqual(['Idle', '4× RTX 6000 Ada']);
    const progress = await cloudProgress(userCtx(db, admin, at(7 * MIN)), added.vmId);
    expect(progress.steps.map((step) => [step.state, step.detail])).toEqual([
      ['done', 'Took 1 min'],
      ['done', 'Took 4 min'],
      ['done', 'Took 1 min'],
      ['done', 'Took 1 min'],
    ]);
    expect([progress.ready, progress.shutdown, progress.cost]).toEqual([true, null, 'US$ 0.37']);
  });

  it('a VM that fails or stalls is deleted, and the admin gets one email', async () => {
    const one = await addOne('cloud-01');
    await cloudStep(one.agent(MIN), { step: 'installing' });
    await cloudStep(one.agent(5 * MIN), { step: 'licensing' });
    await cloudStep(one.agent(6 * MIN), { step: 'failed', message: 'No free Maxon license' });
    expect(await db.machine.findUniqueOrThrow({ where: { id: one.machine.id } })).toMatchObject({ enabled: false });
    const two = await addOne('cloud-02', 0, 'gpu_1x_6000_ada');

    // A criação tem 25 min (29/10/2026: a Shadeform leva ~10 min para ligar a VM); aos 16, ainda espera.
    expect((await cloudTick(systemCtx(db, at(16 * MIN)), { massed: cloud })).deleted).toEqual(['CLOUD-01']);
    const round = await cloudTick(systemCtx(db, at(26 * MIN)), { massed: cloud });
    expect(round.deleted).toEqual(['CLOUD-02']);
    expect(cloud.terminated).toEqual(['vm-1', 'vm-2']);
    expect(round.alerts.map((alert) => [alert.machine, alert.message])).toEqual([
      ['CLOUD-01', 'No free Maxon license'],
      ['CLOUD-02', 'The setup stopped while creating the VM (nothing new in 25 minutes).'],
    ]);
    expect(await vmOf(two.added.vmId)).toMatchObject({ status: 'OFF', terminatedAt: at(26 * MIN), stopReason: 'failed' });
    await markCloudAlerted(systemCtx(db, at(26 * MIN)), round.alerts);
    expect((await cloudTick(systemCtx(db, at(27 * MIN)), { massed: cloud })).alerts).toEqual([]);
    // O token da VM apagada não vale mais.
    expect(await db.machineToken.count({ where: { machineId: one.machine.id, revokedAt: null } })).toBe(0);
  });
});

describe('shutting down', () => {
  async function readyOne() {
    const one = await addOne();
    await cloudStep(one.agent(MIN), { step: 'installing' });
    await cloudStep(one.agent(5 * MIN), { step: 'licensing' });
    await cloudStep(one.agent(6 * MIN), { step: 'starting' });
    await hello(one.agent(7 * MIN), HELLO);
    return one;
  }

  it('idle for 15 minutes (22/10/2026; was 30, then 5): the agent gives the license back and the worker deletes the VM', async () => {
    const one = await readyOne();
    expect((await cloudTick(systemCtx(db, at(11 * MIN)), { massed: cloud })).stopped).toEqual([]);
    // Renderizando não está parada.
    await makeJob(userCtx(db, ana, at(8 * MIN)), { name: 'Busy', frames: '1-4', submit: true });
    await skipProbes(db);
    expect((await claim(one.agent(11 * MIN), {})).task).not.toBeNull();
    expect((await cloudTick(systemCtx(db, at(60 * MIN)), { massed: cloud })).stopped).toEqual([]);
    await db.task.updateMany({ where: { machineId: one.machine.id, status: 'RUNNING' }, data: { status: 'DONE', machineId: null } });
    await db.taskAttempt.updateMany({ where: { machineId: one.machine.id }, data: { finishedAt: at(61 * MIN), outcome: 'DONE' } });
    expect((await cloudTick(systemCtx(db, at(75 * MIN)), { massed: cloud })).stopped).toEqual([]);

    expect((await cloudTick(systemCtx(db, at(77 * MIN)), { massed: cloud })).stopped).toEqual(['CLOUD-01']);
    expect(await vmOf(one.added.vmId)).toMatchObject({ status: 'STOPPING', stopReason: 'idle' });
    expect(await db.machine.findUniqueOrThrow({ where: { id: one.machine.id } })).toMatchObject({ enabled: false });
    expect(await status(one.agent(77 * MIN + 10), { telemetry: TELEMETRY })).toMatchObject({ release: true });
    expect(await status(one.agent(78 * MIN), { telemetry: TELEMETRY, released: { ok: true, message: null } })).toMatchObject({ release: false });
    expect(await vmOf(one.added.vmId)).toMatchObject({ status: 'DELETING', licenseReleasedAt: at(78 * MIN) });

    const round = await cloudTick(systemCtx(db, at(79 * MIN)), { massed: cloud });
    expect([round.deleted, cloud.terminated, round.alerts]).toEqual([['CLOUD-01'], ['vm-1'], []]);
    const row = (await listMachines(userCtx(db, admin, at(80 * MIN)))).rows.find((item) => item.id === one.machine.id);
    expect(row).toMatchObject({ statusLabel: 'Off', canShutDown: false });
    expect(row?.cloud).toMatchObject({ live: false, costNote: 'was on 1 h 19 min · US$ 4.16' });
    const progress = await cloudProgress(userCtx(db, admin, at(80 * MIN)), one.added.vmId);
    expect(progress.shutdown?.map((step) => step.state)).toEqual(['done', 'done']);
  });

  it('by the admin; an agent that does not answer in 5 minutes: deleted anyway, with the license warning', async () => {
    const one = await readyOne();
    expect(await rejection(removeMachine(userCtx(db, admin, at(8 * MIN)), { machineId: one.machine.id }))).toMatchObject({ reason: 'CLOUD_MACHINE_ON' });
    expect(await rejection(shutDownCloudMachine(userCtx(db, ana, at(8 * MIN)), { machineId: one.machine.id }))).toBeInstanceOf(ForbiddenError);
    expect(await shutDownCloudMachine(userCtx(db, admin, at(8 * MIN)), { machineId: one.machine.id })).toEqual({ id: one.machine.id, status: 'STOPPING' });
    expect((await cloudTick(systemCtx(db, at(12 * MIN)), { massed: cloud })).deleted).toEqual([]);
    const round = await cloudTick(systemCtx(db, at(14 * MIN)), { massed: cloud });
    expect(round.deleted).toEqual(['CLOUD-01']);
    expect(round.alerts[0]?.message).toContain('did not give the Maxon license back in 5 minutes');
    await expect(removeMachine(userCtx(db, admin, at(15 * MIN)), { machineId: one.machine.id })).resolves.toMatchObject({ removed: 'deleted' });
  });

  it('before the agent is up, the VM is deleted right away; the name comes back for a new VM', async () => {
    const one = await addOne();
    await cloudStep(one.agent(MIN), { step: 'installing' });
    expect(await shutDownCloudMachine(userCtx(db, admin, at(2 * MIN)), { machineId: one.machine.id })).toMatchObject({ status: 'DELETING' });
    expect((await cloudTick(systemCtx(db, at(2 * MIN + 1)), { massed: cloud })).deleted).toEqual(['CLOUD-01']);
    expect((await cloudProgress(userCtx(db, admin, at(3 * MIN)), one.added.vmId)).shutdown?.map((step) => step.label)).toEqual(['No Maxon license to give back', 'VM deleted on Massed']);
    expect((await cloudOptions(userCtx(db, admin, at(3 * MIN)), { massed: cloud }, ENV)).suggestedName).toBe('CLOUD-01');
    // "Turn on" na linha desligada, com a placa da última vez; a artista não vê.
    const off = (await listMachines(userCtx(db, admin, at(3 * MIN)))).rows.find((item) => item.id === one.machine.id);
    expect(off?.turnOn).toEqual({ lastProduct: 'gpu_4x_6000_ada', lastProvider: 'massed', idleShutdown: true, lastRecipes: ['c4d-redshift'] });
    expect((await listMachines(userCtx(db, ana, at(3 * MIN)))).rows.find((item) => item.id === one.machine.id)?.turnOn).toBeNull();
    const again = await addOne('CLOUD-01', 4 * MIN);
    expect((await listMachines(userCtx(db, admin, at(4 * MIN)))).rows.find((item) => item.id === one.machine.id)?.turnOn).toBeNull();
    expect(again.machine.id).toBe(one.machine.id);
    expect(await db.cloudVm.count({ where: { machineId: one.machine.id } })).toBe(2);
  });

  it('a VM deleted outside Rende turns off', async () => {
    const one = await readyOne();
    cloud.instances.delete('vm-1');
    expect((await cloudTick(systemCtx(db, at(8 * MIN)), { massed: cloud })).deleted).toEqual(['CLOUD-01']);
    expect(await vmOf(one.added.vmId)).toMatchObject({ status: 'OFF', failure: 'The VM was deleted outside Rende.' });
  });

  it('uses both clouds: the admin picks one, and each VM stays with the one it was born on (30/10/2026)', async () => {
    const shade = fakeCloud({ gpu_4x_pro_6000_blackwell: { cents: 1566, available: 1 } }, 'shadeform');
    const clouds = { massed: cloud, shadeform: shade };
    const options = await cloudOptions(userCtx(db, admin), clouds, ENV, 'shadeform');
    expect([options.providers.map((item) => item.label), options.provider]).toEqual([['Massed', 'Shadeform'], 'shadeform']);
    expect(options.models.find((model) => model.id === 'pro6000')?.sizes.find((size) => size.gpus === 4)).toMatchObject({ cents: 1566, available: 1 });
    expect((await cloudOptions(userCtx(db, admin), clouds, ENV)).provider).toBe('massed');

    const added = await addCloudMachine(userCtx(db, admin), clouds, { name: 'cloud-02', product: 'gpu_4x_pro_6000_blackwell', provider: 'shadeform' }, ENV);
    expect([shade.launched.length, cloud.launched.length]).toEqual([1, 0]);
    expect(await vmOf(added.vmId)).toMatchObject({ provider: 'shadeform', centsPerHour: 1566 });
    const massedHasNone = await rejection(addCloudMachine(userCtx(db, admin), clouds, { name: 'cloud-03', product: 'gpu_4x_pro_6000_blackwell', provider: 'massed' }, ENV));
    expect(massedHasNone).toMatchObject({ reason: 'CLOUD_OUT_OF_STOCK', message: 'Massed has no 4× RTX PRO 6000 free right now.' });

    // O worker cuida dela pela Shadeform; sem a chave da Shadeform, ela vira erro (e a Massed nem é chamada).
    expect((await cloudTick(systemCtx(db, at(MIN)), { massed: cloud })).errors).toEqual(['CLOUD-02: its VM is on Shadeform, which is not set up on this server.']);
    shade.instances.clear();
    expect((await cloudTick(systemCtx(db, at(2 * MIN)), clouds)).deleted).toEqual(['CLOUD-02']);
    expect(cloud.terminated).toEqual([]);
  });
});

describe('the Shadeform credit (20/11/2026)', () => {
  it('under US$ 5, its VMs shut down the normal way (the license goes back first); Massed and a VM in setup too', async () => {
    const shade = fakeCloud({ gpu_4x_l40s: { cents: 600, available: 2 } }, 'shadeform');
    let balance = 2000;
    shade.balanceCents = async () => balance;
    const clouds = { massed: cloud, shadeform: shade };
    const env = { ...ENV, RENDE_CLOUD_MAX_MACHINES: '3' };
    const ready = await addCloudMachine(userCtx(db, admin), clouds, { name: 'cloud-04', product: 'gpu_4x_l40s', provider: 'shadeform' }, env);
    const agent = (s: number): AgentCtx => machineCtx(db, { id: ready.machineId, name: ready.name }, at(s));
    await cloudStep(agent(MIN), { step: 'installing' });
    await cloudStep(agent(5 * MIN), { step: 'licensing' });
    await cloudStep(agent(6 * MIN), { step: 'starting' });
    await hello(agent(7 * MIN), HELLO);
    const setup = await addCloudMachine(userCtx(db, admin, at(7 * MIN)), clouds, { name: 'cloud-01', product: 'gpu_4x_l40s', provider: 'shadeform' }, env);
    const massed = await addCloudMachine(userCtx(db, admin, at(7 * MIN)), clouds, { name: 'cloud-02', product: 'gpu_1x_6000_ada' }, env);

    // US$ 20: nada.
    expect((await cloudTick(systemCtx(db, at(8 * MIN)), clouds)).outOfCredit).toEqual([]);
    // US$ 4,99: as duas da Shadeform saem; a da Massed fica.
    balance = 499;
    const round = await cloudTick(systemCtx(db, at(9 * MIN)), clouds);
    expect([[...round.outOfCredit].sort(), round.deleted, round.alerts]).toEqual([['CLOUD-04', 'CLOUD-01'].sort(), ['CLOUD-01'], []]);
    expect(await vmOf(ready.vmId)).toMatchObject({ status: 'STOPPING', stopReason: 'credit', failure: null });
    expect(await vmOf(setup.vmId)).toMatchObject({ status: 'OFF', stopReason: 'credit' });
    expect((await vmOf(massed.vmId)).status).toBe('CREATING');
    expect(await db.machine.findUniqueOrThrow({ where: { id: ready.machineId } })).toMatchObject({ enabled: false });
    // O agente devolve a licença, e só depois a VM é apagada.
    expect(await status(agent(9 * MIN + 10), { telemetry: TELEMETRY })).toMatchObject({ release: true });
    await status(agent(9 * MIN + 30), { telemetry: TELEMETRY, released: { ok: true, message: null } });
    // Já saindo: não pergunta o saldo de novo.
    shade.balanceCents = async () => {
      throw new Error('should not ask');
    };
    const after = await cloudTick(systemCtx(db, at(10 * MIN)), clouds);
    expect([after.outOfCredit, after.deleted, after.errors, after.alerts]).toEqual([[], ['CLOUD-04'], [], []]);
    expect(await vmOf(ready.vmId)).toMatchObject({ status: 'OFF', licenseReleasedAt: at(9 * MIN + 30) });
  });

  it('a balance it cannot read is an error in the log, and nothing shuts down', async () => {
    const shade = fakeCloud({ gpu_4x_l40s: { cents: 600, available: 2 } }, 'shadeform');
    shade.balanceCents = async () => {
      throw new Error('Shadeform did not answer (fetch failed).');
    };
    await addCloudMachine(userCtx(db, admin), { shadeform: shade }, { name: 'cloud-04', product: 'gpu_4x_l40s', provider: 'shadeform' }, ENV);
    const round = await cloudTick(systemCtx(db, at(MIN)), { shadeform: shade });
    expect([round.outOfCredit, round.errors]).toEqual([[], ['Shadeform: could not read the balance (Shadeform did not answer (fetch failed).)']]);
  });
});

describe('the cost', () => {
  it('"Cloud now": the machines on, their price per hour and what the cloud cost today', async () => {
    expect(await cloudSummary(userCtx(db, admin))).toBeNull();
    await addOne('cloud-01', 0);
    await addOne('cloud-02', 0, 'gpu_1x_6000_ada');
    // T0 é 12:00 UTC (9:00 em São Paulo): 1 hora depois, US$ 3,16 + US$ 0,79.
    expect(await cloudSummary(userCtx(db, admin, at(60 * MIN)))).toEqual({ machines: 2, rate: 'US$ 3.95/h', today: 'US$ 3.95' });
  });

  it('only the admin sees it', async () => {
    await addOne();
    expect((await listMachines(userCtx(db, ana, at(MIN)))).cloud).toBeNull();
    expect((await listMachines(userCtx(db, admin, at(MIN)))).cloud).toMatchObject({ machines: 1 });
    expect(T0.toISOString()).toBe('2026-10-12T12:00:00.000Z');
  });
});

describe('the renderers of a cloud machine (22/12/2026, etapa 6)', () => {
  beforeEach(async () => {
    await syncBuiltInRecipes(db, await readRecipeFiles('recipes'));
    await db.recipe.update({ where: { id: 'blender-cycles' }, data: { access: 'ADMINS' } });
  });

  const blenderVm = (name = 'CLOUD-02') => addCloudMachine(userCtx(db, admin), { massed: cloud }, { name, product: 'gpu_1x_6000_ada', recipes: ['blender-cycles'] }, ENV);

  it('offers the recipes that are on and install on Linux; without the Maxon login, only the ones that do not need it', async () => {
    const options = await cloudOptions(userCtx(db, admin), { massed: cloud }, ENV);
    expect(options.renderers).toEqual([
      { id: 'c4d-redshift', name: 'Cinema 4D + Redshift', maxonLicense: true },
      { id: 'blender-cycles', name: 'Blender + Cycles', maxonLicense: false },
    ]);
    const noLogin = await cloudOptions(userCtx(db, admin), { massed: cloud }, {});
    expect([noLogin.unavailable, noLogin.renderers.map((item) => item.id)]).toEqual([null, ['blender-cycles']]);
    await db.recipe.update({ where: { id: 'blender-cycles' }, data: { access: 'OFF' } });
    expect((await cloudOptions(userCtx(db, admin), { massed: cloud }, ENV)).renderers.map((item) => item.id)).toEqual(['c4d-redshift']);
    expect(await rejection(blenderVm())).toMatchObject({ reason: 'CLOUD_RENDERER' });
  });

  // A etapa 8c: o `install/linux` pergunta o que instalar, com o token da máquina.
  it('the Linux installer gets the same list as plain lines, and the install of one that is on', async () => {
    expect(await linuxRendererList({ db })).toBe('c4d-redshift|Cinema 4D + Redshift|1|0|\nblender-cycles|Blender + Cycles|0|1|/opt/blender/blender;blender\n');
    expect(await linuxRendererScript({ db }, 'blender-cycles')).toContain('/opt/blender');
    for (const id of ['c4d-redshift', 'nope']) await expect(linuxRendererScript({ db }, id)).rejects.toThrow('not');
    await db.recipe.update({ where: { id: 'blender-cycles' }, data: { access: 'OFF' } });
    await expect(linuxRendererScript({ db }, 'blender-cycles')).rejects.toThrow('not');
  });

  it('only Blender: no Maxon login in the script, 3 steps, Blender on and Redshift off, and nothing to give back', async () => {
    const added = await blenderVm();
    const machine = { id: added.machineId, name: added.name };
    const agent = (s: number): AgentCtx => machineCtx(db, machine, at(s));
    expect(await vmOf(added.vmId)).toMatchObject({ recipes: ['blender-cycles'], maxonLicense: false });
    expect(await db.machineRecipe.findMany({ where: { machineId: machine.id }, select: { recipeId: true, enabled: true }, orderBy: { recipeId: 'asc' } })).toEqual([
      { recipeId: 'blender-cycles', enabled: true },
      { recipeId: 'c4d-redshift', enabled: false },
    ]);
    const script = await cloudSetupFor(systemCtx(db, at(MIN)), codeOf(cloud.launched[0]?.command ?? ''), {});
    expect(script).toContain('WITH_C4D=0');
    expect(script).toContain("install_renderer 'Blender + Cycles'");
    expect(script).not.toContain('secret');

    await cloudStep(agent(2 * MIN), { step: 'installing' });
    // O mesmo passo de novo: a subida está viva, e o relógio da subida parada recomeça.
    await cloudStep(agent(10 * MIN), { step: 'installing', message: 'Blender + Cycles' });
    expect((await cloudTick(systemCtx(db, at(20 * MIN)), { massed: cloud })).deleted).toEqual([]);
    expect((await listMachines(userCtx(db, admin, at(20 * MIN)))).rows[0]).toMatchObject({ statusLabel: 'Setting up 2/3', doing: { label: 'Installing the renderers' } });
    await cloudStep(agent(21 * MIN), { step: 'starting' });
    await hello(agent(22 * MIN), { ...HELLO, c4dVersion: null, recipes: [] });
    const progress = await cloudProgress(userCtx(db, admin, at(23 * MIN)), added.vmId);
    expect(progress.steps.map((step) => [step.label, step.state])).toEqual([['Creating the VM on Massed', 'done'], ['Installing Blender + Cycles', 'done'], ['Starting the agent', 'done']]);

    await shutDownCloudMachine(userCtx(db, admin, at(24 * MIN)), { machineId: machine.id });
    // Um agente que não achou licença para devolver não vira email.
    await status(agent(24 * MIN + 10), { telemetry: TELEMETRY, released: { ok: false, message: 'no mx1' } });
    const round = await cloudTick(systemCtx(db, at(25 * MIN)), { massed: cloud });
    expect([round.deleted, round.alerts]).toEqual([['CLOUD-02'], []]);
    expect((await cloudProgress(userCtx(db, admin, at(26 * MIN)), added.vmId)).shutdown?.[0]).toMatchObject({ label: 'Agent stopped', state: 'done' });

    // De volta com o Cinema 4D: o Redshift liga de novo.
    expect((await listMachines(userCtx(db, admin, at(27 * MIN)))).rows[0]?.turnOn?.lastRecipes).toEqual(['blender-cycles']);
    await addOne('cloud-02', 28 * MIN, 'gpu_1x_6000_ada');
    expect((await db.machineRecipe.findUniqueOrThrow({ where: { machineId_recipeId: { machineId: machine.id, recipeId: 'c4d-redshift' } } })).enabled).toBe(true);
  });

  it('a setup with no free license does not send the admin to the Maxon portal', async () => {
    const { added, agent } = await addOne();
    await cloudStep(agent(MIN), { step: 'licensing' });
    await cloudStep(agent(2 * MIN), { step: 'failed', message: 'No free Maxon license' });
    expect((await cloudProgress(userCtx(db, admin, at(3 * MIN)), added.vmId)).shutdown?.[0]).toMatchObject({ label: 'No Maxon license to give back' });
  });

  it('the free lanes of a Blender machine do not count for an urgent Redshift job', async () => {
    const tower = await makeMachine(db, 'TORRE');
    const slow = await makeJob(userCtx(db, ana), { frames: '1-10', submit: true });
    await skipProbes(db);
    await db.machine.update({ where: { id: tower.id }, data: { lastSeenAt: T0 } });
    expect((await claim(machineCtx(db, tower), {})).task?.job.id).toBe(slow.id);
    await makeJob(userCtx(db, admin), { frames: '1-2', priority: 90, submit: true });
    await skipProbes(db);
    const blender = await blenderVm();
    await db.machine.update({ where: { id: blender.machineId }, data: { lastSeenAt: T0, os: 'linux' } });
    // Com o Redshift ligado nela, a pista livre bastaria; só com o Blender, a torre tem que ceder.
    await db.machineRecipe.updateMany({ where: { machineId: blender.machineId, recipeId: 'c4d-redshift' }, data: { enabled: true } });
    expect(await requestYields(systemCtx(db, T0))).toEqual([]);
    await db.machineRecipe.updateMany({ where: { machineId: blender.machineId, recipeId: 'c4d-redshift' }, data: { enabled: false } });
    expect(await requestYields(systemCtx(db, T0))).toHaveLength(1);
  });
});
