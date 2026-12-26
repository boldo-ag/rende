/**
 * A MANUTENÇÃO PELO PAINEL no agente (marco 9): o estado da máquina (`telemetry.ts`: o `nvidia-smi`, o uso
 * da CPU, o disco), o laço do estado (`maintenance.ts`: manda a cada 30 s e atende o "Clean cache", o
 * "Show agent log" e o "Restart machine"), o fim do log e o "Clean cache" no disco (`disk.ts`).
 */
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { MachineTelemetry, StatusRequestInput, StatusResponse } from '../src/lib/agent/protocol';
import type { AgentApi } from '../agent/api';
import { cleanCache, holdDir, SCENE_READY_MARKER, type FreeBytes } from '../agent/disk';
import { createLogger } from '../agent/logger';
import { readTail, restartCommand, statusLoop } from '../agent/maintenance';
import { cpuUsage, createTelemetry, parseCpuSensors, parseGpuTelemetry, sensorNumber, sensorUrls } from '../agent/telemetry';

const GB = 1024 ** 3;

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'rende-maintenance-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const SMI = ['0, NVIDIA GeForce RTX 4090, 71, 98, 18432, 24564, 412.33, 581.57', '1, NVIDIA GeForce RTX 4090, [N/A], [Not Supported], 120, 24564, [N/A], 581.57', ''].join('\r\n');

describe('the machine status', () => {
  it('reads each GPU from nvidia-smi, with null for what the card does not say', () => {
    expect(parseGpuTelemetry(SMI)).toEqual([
      { index: 0, name: 'NVIDIA GeForce RTX 4090', tempC: 71, utilPct: 98, memUsedMB: 18432, memTotalMB: 24564, powerW: 412.33, driver: '581.57' },
      { index: 1, name: 'NVIDIA GeForce RTX 4090', tempC: null, utilPct: null, memUsedMB: 120, memTotalMB: 24564, powerW: null, driver: '581.57' },
    ]);
    expect(parseGpuTelemetry('No devices were found\n')).toEqual([]);
    expect(parseGpuTelemetry('')).toEqual([]);
  });

  it('measures the CPU use between two readings', () => {
    expect(cpuUsage(null, { idle: 100, total: 200 })).toBeNull();
    expect(cpuUsage({ idle: 100, total: 200 }, { idle: 150, total: 400 })).toBe(75);
    expect(cpuUsage({ idle: 100, total: 200 }, { idle: 100, total: 200 })).toBeNull();
  });

  it('collects the GPUs, the CPU, the memory, the disk of the work folder and the uptime', async () => {
    const asked: string[] = [];
    const collect = createTelemetry({
      platform: 'win32',
      workDir: root,
      run: async (command) => {
        asked.push(command);
        return SMI;
      },
      cpuSensors: async () => ({ tempC: 71.5, powerW: 142.3 }),
    });
    const first = await collect();
    const second = await collect();
    expect(asked).toEqual(['nvidia-smi', 'nvidia-smi']);
    expect(first.cpu).toMatchObject({ tempC: 71.5, powerW: 142.3 });
    expect(first.gpus).toHaveLength(2);
    expect(first.cpu.usagePct).toBeNull();
    expect(second.cpu.cores).toBeGreaterThan(0);
    expect(first.memory.totalMB).toBeGreaterThan(0);
    expect(first.disk.path).toBe(root);
    expect(first.disk.freeBytes).toBeGreaterThan(0);
    expect(first.uptimeSeconds).toBeGreaterThan(0);
    // Sem `nvidia-smi` (o Mac): as placas vão vazias.
    expect((await createTelemetry({ platform: 'darwin', workDir: root, run: async () => SMI })()).gpus).toEqual([]);
  });

  it('reads the CPU temperature and power from the LibreHardwareMonitor data.json', () => {
    const sensor = (Text: string, Type: string, RawValue: number | null) => ({ id: 0, Text, Type, RawValue, SensorId: `/x/${Text}`, Value: '', Children: [] });
    const tree = (hardwareId: string, sensors: object[]) => ({
      Text: 'Sensor',
      Children: [
        {
          Text: 'TOWER-02',
          Children: [
            { Text: 'Motherboard', HardwareId: '/motherboard', Children: [{ Text: 'Temperatures', Children: [sensor('System', 'Temperature', 99)] }] },
            { Text: 'CPU', HardwareId: hardwareId, Children: [{ Text: 'Temperatures', Children: sensors }] },
            { Text: 'RTX 4090', HardwareId: '/gpu-nvidia/0', Children: [{ Text: 'Temperatures', Children: [sensor('GPU Core', 'Temperature', 70)] }] },
          ],
        },
      ],
    });
    // Ryzen: o "Core (Tctl/Tdie)", e não o maior (o CCD) nem o da placa-mãe.
    expect(parseCpuSensors(tree('/amdcpu/0', [sensor('Core (Tctl/Tdie)', 'Temperature', 74.25), sensor('CCD1 (Tdie)', 'Temperature', 80), sensor('Package', 'Power', 142.34)]))).toEqual({ tempC: 74.3, powerW: 142.3 });
    // Intel: o "CPU Package".
    expect(parseCpuSensors(tree('/intelcpu/0', [sensor('CPU Core #1', 'Temperature', 61), sensor('CPU Package', 'Temperature', 66), sensor('CPU Package', 'Power', 95)]))).toEqual({ tempC: 66, powerW: 95 });
    // Sem o nome conhecido: a maior temperatura do processador; sem valor, nada.
    expect(parseCpuSensors(tree('/amdcpu/0', [sensor('Core #1', 'Temperature', 58), sensor('Core #2', 'Temperature', 63)]))).toEqual({ tempC: 63, powerW: null });
    expect(parseCpuSensors(tree('/amdcpu/0', [sensor('Core (Tctl/Tdie)', 'Temperature', null)]))).toEqual({ tempC: null, powerW: null });
    expect(parseCpuSensors('not json')).toEqual({ tempC: null, powerW: null });
  });

  it('reads the 0.9.6 data.json, where RawValue is text in the language of Windows (17/10/2026)', () => {
    // O formato da 0.9.6 (`string.Format(sensorNode.Format, value)`): "74,3 °C" no Windows em português.
    const sensor = (Text: string, Type: string, RawValue: string, Value = '') => ({ id: 0, Text, Type, RawValue, SensorId: `/amdcpu/0/${Text}`, Value, Children: [] });
    const tree = { Text: 'Sensor', Children: [{ Text: 'TOWER-01', Children: [{ Text: 'AMD Ryzen Threadripper PRO 5965WX', HardwareId: '/amdcpu/0', Children: [{ Text: 'Temperatures', Children: [sensor('Core (Tctl/Tdie)', 'Temperature', '74,3 °C'), sensor('CCD1 (Tdie)', 'Temperature', '80,0 °C')] }, { Text: 'Powers', Children: [sensor('Package', 'Power', '142,3 W')] }] }] }] };
    expect(parseCpuSensors(tree)).toEqual({ tempC: 74.3, powerW: 142.3 });
    // Sem `RawValue`, o `Value`; e o ponto também vale.
    expect([sensorNumber('61.5 °C'), sensorNumber(66), sensorNumber(''), sensorNumber('N/A'), sensorNumber(Number.NaN)]).toEqual([61.5, 66, null, null, null]);
    const valueOnly = { Text: 'CPU', HardwareId: '/intelcpu/0', Children: [{ Text: 'CPU Package', Type: 'Temperature', Value: '58,0 °C', Children: [] }] };
    expect(parseCpuSensors(valueOnly)).toEqual({ tempC: 58, powerW: null });
  });

  it('looks for the LibreHardwareMonitor on 127.0.0.1 and on the IPv4 addresses of the machine', () => {
    const interfaces = {
      lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
      Ethernet: [
        { address: '192.168.0.21', family: 'IPv4', internal: false },
        { address: 'fe80::1', family: 'IPv6', internal: false },
      ],
    } as unknown as Parameters<typeof sensorUrls>[0];
    expect(sensorUrls(interfaces)).toEqual(['http://127.0.0.1:8085/data.json', 'http://192.168.0.21:8085/data.json']);
  });

  it('restarts Windows with a 10 s warning, Linux with systemd, and never the Mac', () => {
    expect(restartCommand('win32')).toEqual({ command: 'shutdown.exe', args: ['/r', '/t', '10', '/c', 'Rende: restart asked from the panel', '/d', 'p:0:0'] });
    expect(restartCommand('linux')).toEqual({ command: 'sudo', args: ['-n', 'systemctl', 'reboot'] });
    expect(restartCommand('darwin')).toBeNull();
  });
});

describe('the agent log', () => {
  it('sends the end of the log, starting on a whole line', async () => {
    const file = join(root, 'agent.log');
    await writeFile(file, ['first line', 'second line', 'third line', ''].join('\n'));
    expect(await readTail(file)).toBe('first line\nsecond line\nthird line\n');
    expect(await readTail(file, 16)).toBe('third line\n');
  });
});

describe('Clean cache', () => {
  it('deletes every cached scene and frame folder no task holds, and says how much it freed', async () => {
    const work = join(root, 'work');
    const scene = join(work, 'scenes', 'fresh');
    const held = join(work, 'scenes', 'held');
    const frames = join(work, 'out', 'job-3');
    for (const dir of [scene, held, frames]) await mkdir(dir, { recursive: true });
    await writeFile(join(scene, SCENE_READY_MARKER), '{}');
    await writeFile(join(held, SCENE_READY_MARKER), '{}');
    await writeFile(join(frames, 'shot0001.png'), 'png');
    // Cada pasta ocupa 10 GB enquanto existe.
    const free: FreeBytes = async () => (100 - [scene, held, frames].filter((dir) => existsSync(dir)).length * 10) * GB;
    const release = holdDir(held);
    try {
      expect(await cleanCache({ workDir: work, prefsRoot: null, free })).toEqual({ removed: 2, freedBytes: 20 * GB });
      expect([scene, held, frames].map((dir) => existsSync(dir))).toEqual([false, true, false]);
    } finally {
      release();
    }
  });
});

describe('the status loop', () => {
  const TELEMETRY: MachineTelemetry = { gpus: [], cpu: { model: null, cores: 4, usagePct: 10 }, memory: { totalMB: 1024, freeMB: 512 }, disk: { path: '/', totalBytes: null, freeBytes: null }, uptimeSeconds: 60 };

  function loopApi(replies: readonly Partial<StatusResponse>[], stop: AbortController): { api: AgentApi; sent: StatusRequestInput[] } {
    const sent: StatusRequestInput[] = [];
    const api = {
      status: async (body: StatusRequestInput): Promise<StatusResponse> => {
        sent.push(body);
        const reply = replies[sent.length - 1];
        if (reply === undefined) {
          stop.abort();
          return { update: false, restart: false, clean: null, sendLog: false, release: false };
        }
        return { update: false, restart: false, clean: null, sendLog: false, release: false, ...reply };
      },
    } as unknown as AgentApi;
    return { api, sent };
  }

  it('cleans the cache and sends the log right away when the admin asks, and calls the restart', async () => {
    const work = join(root, 'work');
    await mkdir(join(work, 'scenes', 'old'), { recursive: true });
    await writeFile(join(work, 'scenes', 'old', SCENE_READY_MARKER), '{}');
    const logFile = join(root, 'agent.log');
    await writeFile(logFile, 'started\nrendering frame 1\n');
    const stop = new AbortController();
    const asked = '2026-10-15T12:00:00.000Z';
    const { api, sent } = loopApi([{ clean: asked, sendLog: true }, { clean: asked }, { restart: true }], stop);
    const restarts: string[] = [];
    await statusLoop({
      api,
      collect: async () => TELEMETRY,
      logger: createLogger({ out: () => undefined, err: () => undefined }),
      logFile,
      workDir: work,
      prefsRoot: null,
      signal: stop.signal,
      onRestart: () => restarts.push('restart'),
      everyMs: 5,
      free: async () => 50 * GB,
    });
    // O 2º estado sai na hora com o log e a limpeza; o mesmo pedido de limpeza não limpa de novo.
    expect(sent[0]).toEqual({ telemetry: TELEMETRY });
    expect(sent[1]).toEqual({ telemetry: TELEMETRY, log: 'started\nrendering frame 1\n', cleaned: { requestedAt: asked, freedBytes: 0 } });
    expect(sent[2]).toEqual({ telemetry: TELEMETRY });
    expect(existsSync(join(work, 'scenes', 'old'))).toBe(false);
    expect(restarts).toEqual(['restart']);
  });

  it('a server that is down does not stop the loop', async () => {
    const stop = new AbortController();
    let calls = 0;
    const api = {
      status: async (): Promise<StatusResponse> => {
        calls += 1;
        if (calls === 3) stop.abort();
        throw new Error('fetch failed');
      },
    } as unknown as AgentApi;
    const warnings: string[] = [];
    await statusLoop({
      api,
      collect: async () => TELEMETRY,
      logger: createLogger({ out: () => undefined, err: (line) => warnings.push(line) }),
      logFile: join(root, 'none.log'),
      workDir: root,
      prefsRoot: null,
      signal: stop.signal,
      onRestart: () => undefined,
      everyMs: 5,
    });
    expect(calls).toBe(3);
    expect(warnings.filter((line) => line.includes('could not send the machine status'))).toHaveLength(1);
  });
});
