/**
 * O MARCO 9 no banco de verdade (`npm run test:db`): o estado da máquina (`/api/agent/status`), os pedidos
 * do admin ("Restart machine", "Clean cache", "Show agent log"), os alertas por email (disco, placa
 * quente, falhas seguidas, uma vez por situação) e a página da máquina.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { claim, hello, release, status } from '@/lib/agent/api';
import type { MachineTelemetry, StatusResponse } from '@/lib/agent/protocol';
import { ConflictError, ForbiddenError } from '@/lib/errors';
import { requestMaintenance } from '@/lib/machines/commands';
import { getMachineDetail } from '@/lib/machines/detail';
import { checkMachineHealth, healthAlertMail, markHealthAlerted, rearmHealthAlerts } from '@/lib/machines/health-alerts';

import { at, machineCtx, makeJob, makeMachine, makeUser, openDb, resetDb, skipProbes, systemCtx, T0, userCtx, type TestMachine, type UserActor } from './support';

const db = openDb();
let admin: UserActor;
let ana: UserActor;

beforeEach(async () => {
  await resetDb(db);
  admin = await makeUser(db, 'admin@example.com', 'ADMIN');
  ana = await makeUser(db, 'ana@example.com', 'ARTIST');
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

const GIB = 1024 ** 3;

function telemetry(over: { freeGib?: number; temps?: (number | null)[] } = {}): MachineTelemetry {
  return {
    gpus: (over.temps ?? [62, 64]).map((tempC, index) => ({ index, name: 'NVIDIA GeForce RTX 4090', tempC, utilPct: 97, memUsedMB: 12_000, memTotalMB: 24_564, powerW: 410.5, driver: '581.57' })),
    cpu: { model: 'AMD Ryzen 9 7950X', cores: 32, usagePct: 18.5, tempC: 91.4, powerW: 140.2 },
    memory: { totalMB: 131_072, freeMB: 65_536 },
    disk: { path: 'C:\\Rende', totalBytes: 1800 * GIB, freeBytes: (over.freeGib ?? 900) * GIB },
    uptimeSeconds: 3 * 86_400 + 4 * 3600,
  };
}

const sendStatus = (machine: TestMachine, now: Date, body: Record<string, unknown> = {}): Promise<StatusResponse> => status(machineCtx(db, machine, now), { telemetry: telemetry(), ...body });

async function failedAttempt(taskId: string, machine: TestMachine, seconds: number, error: string, outcome: 'FAILED' | 'DONE' = 'FAILED'): Promise<void> {
  await db.taskAttempt.create({ data: { taskId, machineId: machine.id, outcome, error: outcome === 'FAILED' ? error : null, startedAt: at(seconds), finishedAt: at(seconds + 30), slot: 'RENDER' } });
}

describe('the machine status', () => {
  it('keeps the last status and tells the agent what the admin asked; the log and the clean come back with it', async () => {
    const machine = await makeMachine(db, 'TOWER-STATUS', { os: 'windows' });
    expect(await sendStatus(machine, at(1))).toEqual({ update: false, restart: false, clean: null, sendLog: false, release: false });
    const saved = await db.machine.findUniqueOrThrow({ where: { id: machine.id } });
    expect(saved.telemetryAt).toEqual(at(1));
    expect(saved.lastSeenAt).toEqual(at(1));
    expect((saved.telemetry as unknown as MachineTelemetry).gpus[0]?.tempC).toBe(62);

    // Só o admin pede; o Mac não reinicia pelo painel.
    expect(await rejection(requestMaintenance(userCtx(db, ana, at(2)), { machineId: machine.id, action: 'log' }))).toBeInstanceOf(ForbiddenError);
    const mac = await makeMachine(db, 'MAC-STATUS', { os: 'macos' });
    expect(await rejection(requestMaintenance(userCtx(db, admin, at(2)), { machineId: mac.id, action: 'restart' }))).toBeInstanceOf(ConflictError);
    await requestMaintenance(userCtx(db, admin, at(2)), { machineId: mac.id, action: 'clean' });

    await requestMaintenance(userCtx(db, admin, at(2)), { machineId: machine.id, action: 'log' });
    await requestMaintenance(userCtx(db, admin, at(3)), { machineId: machine.id, action: 'clean' });
    const asked = await sendStatus(machine, at(4));
    expect(asked).toEqual({ update: false, restart: false, clean: at(3).toISOString(), sendLog: true, release: false });

    // O estado seguinte traz o log e a limpeza: os pedidos somem.
    expect(await sendStatus(machine, at(5), { log: 'line 1\nline 2\n', cleaned: { requestedAt: asked.clean, freedBytes: 120 * GIB } })).toEqual({ update: false, restart: false, clean: null, sendLog: false, release: false });
    const done = await db.machine.findUniqueOrThrow({ where: { id: machine.id } });
    expect(done).toMatchObject({ logTail: 'line 1\nline 2\n', logAt: at(5), logRequestedAt: null, cleanRequestedAt: null, cleanedAt: at(5), cleanedBytes: BigInt(120 * GIB) });

    // Uma limpeza velha (outro pedido) não apaga o pedido novo.
    await requestMaintenance(userCtx(db, admin, at(6)), { machineId: machine.id, action: 'clean' });
    expect((await sendStatus(machine, at(7), { cleaned: { requestedAt: at(3).toISOString(), freedBytes: 0 } })).clean).toBe(at(6).toISOString());
  });

  it('"Restart machine": the status tells the agent, and the hello after the boot clears it', async () => {
    const machine = await makeMachine(db, 'TOWER-RESTART', { os: 'windows' });
    await requestMaintenance(userCtx(db, admin, at(1)), { machineId: machine.id, action: 'restart' });
    expect((await sendStatus(machine, at(2))).restart).toBe(true);
    const back = await hello(machineCtx(db, machine, at(60)), { os: 'windows', hostname: 'tower-01', agentVersion: '0.14.0', c4dVersion: '2026.4', gpuCount: 2, gpuNames: [], renderLanes: 2 });
    expect(back.maintenance).toBe(true);
    expect((await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).restartRequestedAt).toBeNull();
    expect((await sendStatus(machine, at(61))).restart).toBe(false);
  });
});

describe('the machine alerts', () => {
  it('a full disk and a hot GPU alert once, and again only after the machine got out of it', async () => {
    const machine = await makeMachine(db, 'TOWER-HOT', { os: 'windows' });
    await status(machineCtx(db, machine, at(1)), { telemetry: telemetry({ freeGib: 12, temps: [70, 88] }) });
    const first = await checkMachineHealth(systemCtx(db, at(2)));
    expect(first.alerts.map((alert) => [alert.name, alert.kind])).toEqual([
      ['TOWER-HOT', 'disk'],
      ['TOWER-HOT', 'hot'],
    ]);
    expect(first.alerts[1]?.detail).toBe('GPU 1 (NVIDIA GeForce RTX 4090) at 88 °C');
    const mail = healthAlertMail(first.alerts, ['leo@example.com'], 'https://render.example.com/');
    expect(mail.subject).toBe('Rende: 2 machine alerts');
    expect(mail.text).toContain('https://render.example.com/machines/TOWER-HOT');
    await markHealthAlerted(systemCtx(db, at(2)), first.alerts);
    expect((await checkMachineHealth(systemCtx(db, at(3)))).alerts).toEqual([]);

    // Entre os dois limites (40 GB, 82 °C): nada muda. Acima de 50 GB e abaixo de 80 °C: rearma.
    await status(machineCtx(db, machine, at(4)), { telemetry: telemetry({ freeGib: 40, temps: [70, 82] }) });
    expect(await checkMachineHealth(systemCtx(db, at(5)))).toEqual({ alerts: [], rearm: [] });
    await status(machineCtx(db, machine, at(6)), { telemetry: telemetry({ freeGib: 300, temps: [70, 71] }) });
    const calm = await checkMachineHealth(systemCtx(db, at(7)));
    expect(calm.rearm.map((item) => item.kind)).toEqual(['disk', 'hot']);
    await rearmHealthAlerts(systemCtx(db, at(7)), calm.rearm);
    await status(machineCtx(db, machine, at(8)), { telemetry: telemetry({ freeGib: 10 }) });
    expect((await checkMachineHealth(systemCtx(db, at(9)))).alerts.map((alert) => alert.kind)).toEqual(['disk']);
  });

  it('an old status, a machine off in the panel and a lessor machine do not alert', async () => {
    const quiet = await makeMachine(db, 'TOWER-QUIET', { os: 'windows' });
    await status(machineCtx(db, quiet, at(1)), { telemetry: telemetry({ freeGib: 5 }) });
    expect((await checkMachineHealth(systemCtx(db, at(10 * 60)))).alerts).toEqual([]);

    const off = await makeMachine(db, 'TOWER-OFF', { os: 'windows', enabled: false });
    const lessor = await makeMachine(db, 'LUIZ-1', { os: 'windows' });
    await db.machine.update({ where: { id: lessor.id }, data: { ownerId: ana.id } });
    await status(machineCtx(db, off, at(700)), { telemetry: telemetry({ freeGib: 5, temps: [95] }) });
    await status(machineCtx(db, lessor, at(700)), { telemetry: telemetry({ freeGib: 5, temps: [95] }) });
    expect((await checkMachineHealth(systemCtx(db, at(701)))).alerts).toEqual([]);
  });

  it('three failed renders in a row alert once; a finished render rearms it; a cancel in between does not break the row', async () => {
    const job = await makeJob(userCtx(db, ana, T0), { name: 'Failing', frames: '1-10', chunkSize: 10, submit: true });
    await skipProbes(db);
    const task = await db.task.findFirstOrThrow({ where: { jobId: job.id, kind: 'RENDER' } });
    const machine = await makeMachine(db, 'TOWER-FAIL', { os: 'windows' });
    await failedAttempt(task.id, machine, 10, 'one');
    await failedAttempt(task.id, machine, 100, 'two');
    await db.taskAttempt.create({ data: { taskId: task.id, machineId: machine.id, outcome: 'CANCELED', startedAt: at(150), finishedAt: at(160), slot: 'RENDER' } });
    expect((await checkMachineHealth(systemCtx(db, at(170)))).alerts).toEqual([]);
    await failedAttempt(task.id, machine, 200, 'Redshift ran out of GPU memory');
    const alerts = (await checkMachineHealth(systemCtx(db, at(300)))).alerts;
    expect(alerts).toEqual([{ machineId: machine.id, name: 'TOWER-FAIL', kind: 'failures', detail: 'the last 3 renders failed; the latest: Redshift ran out of GPU memory' }]);
    await markHealthAlerted(systemCtx(db, at(300)), alerts);
    await failedAttempt(task.id, machine, 400, 'four');
    expect((await checkMachineHealth(systemCtx(db, at(500)))).alerts).toEqual([]);
    await failedAttempt(task.id, machine, 600, '', 'DONE');
    expect((await checkMachineHealth(systemCtx(db, at(700)))).rearm).toEqual([{ machineId: machine.id, kind: 'failures' }]);
  });

  it('a machine without a Maxon license (15/12/2026): the task goes back without a failure, the email goes once, and a finished task rearms it', async () => {
    const job = await makeJob(userCtx(db, ana, T0), { name: 'Sem licença', frames: '1-10', chunkSize: 10, submit: true });
    await skipProbes(db);
    const machine = await makeMachine(db, 'TOWER-SEM-LICENCA', { os: 'linux' });
    const task = (await claim(machineCtx(db, machine, at(1)), {})).task;
    expect(task?.job.id).toBe(job.id);
    expect(await release(machineCtx(db, machine, at(5)), task?.id, { reason: 'no-license', detail: 'Error: Invalid License' })).toEqual({ ok: true });
    expect(await db.task.findUniqueOrThrow({ where: { id: task?.id } })).toMatchObject({ status: 'QUEUED', failures: 0 });
    const lost = await db.jobEvent.findFirstOrThrow({ where: { jobId: job.id, kind: 'task.lost' } });
    expect(lost.message).toBe('Frames 1-10 went back to the queue: TOWER-SEM-LICENCA has no Maxon license (Error: Invalid License).');

    const alerts = (await checkMachineHealth(systemCtx(db, at(60)))).alerts;
    expect(alerts).toEqual([{ machineId: machine.id, name: 'TOWER-SEM-LICENCA', kind: 'license', detail: 'Cinema 4D says: Error: Invalid License' }]);
    expect(healthAlertMail(alerts, ['admin@example.com'], 'https://render.example.com').subject).toBe('Rende: TOWER-SEM-LICENCA, no Maxon license');
    await markHealthAlerted(systemCtx(db, at(60)), alerts);
    expect((await checkMachineHealth(systemCtx(db, at(120)))).alerts).toEqual([]);
    await failedAttempt(task?.id ?? '', machine, 600, '', 'DONE');
    const after = await checkMachineHealth(systemCtx(db, at(700)));
    expect(after.rearm).toEqual([{ machineId: machine.id, kind: 'license' }]);
    await rearmHealthAlerts(systemCtx(db, at(700)), after.rearm);
    expect((await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).licenseAlertedAt).toBeNull();
  });
});

describe('the machine page', () => {
  it('shows the status, what it is doing, the recent work and, for the admin, the maintenance', async () => {
    const job = await makeJob(userCtx(db, ana, T0), { name: 'CENA04', frames: '1-20', chunkSize: 10, submit: true });
    await skipProbes(db);
    const machine = await makeMachine(db, 'TOWER-PAGE', { os: 'windows' });
    await db.machine.update({ where: { id: machine.id }, data: { agentVersion: '0.14.0', gpuCount: 2, gpuNames: ['RTX 4090', 'RTX 4090'] } });
    await claim(machineCtx(db, machine, at(10)), {});
    await status(machineCtx(db, machine, at(70)), { telemetry: telemetry({ freeGib: 20, temps: [77, 86] }) });

    const forAdmin = await getMachineDetail(userCtx(db, admin, at(100)), { name: 'TOWER-PAGE' });
    expect(forAdmin).toMatchObject({ name: 'TOWER-PAGE', subtitle: 'Tower · Windows', statusLabel: 'Rendering', gpus: '2 × RTX 4090', active: true });
    expect(forAdmin?.doing).toEqual([expect.objectContaining({ jobNumber: job.number, label: `#${job.number} · frames 1-10`, since: 'for 1 min 30 s' })]);
    expect(forAdmin?.recent[0]).toMatchObject({ jobNumber: job.number, job: `#${job.number} · CENA04`, what: 'Frames 1-10', outcome: 'Running', duration: '—' });
    expect(forAdmin?.health?.gpus.map((gpu) => [gpu.temp, gpu.tempTone])).toEqual([
      ['77 °C', 'caution'],
      ['86 °C', 'destructive'],
    ]);
    expect(forAdmin?.health).toMatchObject({ stale: false, driver: '581.57', uptime: '3 days 4 h', disk: { free: '20.0 GB free of 1.8 TB', low: true } });
    // A CPU (o LibreHardwareMonitor da torre): 91 °C é laranja; o processador aguenta mais que a placa.
    expect(forAdmin?.health?.cpu).toMatchObject({ temp: '91 °C', tempTone: 'caution', power: '140 W' });
    expect(forAdmin?.maintenance).toMatchObject({ update: { pending: false }, restart: { pending: false }, clean: { pending: false, last: null }, needsUpdate: false });
    expect(forAdmin?.month.hours).toBe('0 h');

    // A artista vê a máquina, sem a manutenção; o estado de 5 min atrás aparece velho.
    const forAna = await getMachineDetail(userCtx(db, ana, at(400)), { name: 'TOWER-PAGE' });
    expect(forAna?.maintenance).toBeNull();
    expect(forAna?.health?.stale).toBe(true);
    expect(await getMachineDetail(userCtx(db, ana, at(400)), { name: 'NOPE' })).toBeNull();
  });
});
