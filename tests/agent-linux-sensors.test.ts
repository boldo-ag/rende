/**
 * A CPU no Linux (20/11/2026, `agent/linux-sensors.ts`): a temperatura do `/sys/class/hwmon` e o consumo do
 * RAPL, em pastas de mentira com o mesmo desenho das torres (Threadripper PRO 5975WX: `k10temp`, `nvme`,
 * `asus`; `intel-rapl:0` e o subdomínio `intel-rapl:0:0`).
 */
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createLinuxCpuSensors, createRaplReader, readLinuxCpuTemp, watts } from '../agent/linux-sensors';

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'rende-sensors-'));
});

afterEach(async () => {
  vi.useRealTimers();
  await rm(root, { recursive: true, force: true });
});

async function chip(index: number, name: string, temps: Record<string, number>): Promise<void> {
  const dir = join(root, 'hwmon', `hwmon${index}`);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'name'), `${name}\n`);
  let n = 1;
  for (const [label, milli] of Object.entries(temps)) {
    await writeFile(join(dir, `temp${n}_input`), `${milli}\n`);
    if (!label.startsWith('temp')) await writeFile(join(dir, `temp${n}_label`), `${label}\n`);
    n += 2;
  }
}

async function rapl(name: string, uj: number, max = 65_532_610_987): Promise<void> {
  const dir = join(root, 'powercap', name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'energy_uj'), `${uj}\n`);
  await writeFile(join(dir, 'max_energy_range_uj'), `${max}\n`);
}

describe('the CPU temperature on Linux', () => {
  it('reads Tctl of k10temp (Ryzen, Threadripper), not the NVMe', async () => {
    await chip(0, 'nvme', { Composite: 44850, 'Sensor 2': 74850 });
    await chip(1, 'k10temp', { Tctl: 44500, Tccd1: 45750, Tccd7: 51250 });
    await mkdir(join(root, 'hwmon', 'hwmon2'), { recursive: true });
    await writeFile(join(root, 'hwmon', 'hwmon2', 'name'), 'asus\n');
    expect(await readLinuxCpuTemp(join(root, 'hwmon'))).toBe(44.5);
  });

  it('Intel: the hottest package of coretemp; zenpower: Tdie', async () => {
    await chip(0, 'coretemp', { 'Package id 0': 61000, 'Core 0': 58000 });
    await chip(1, 'coretemp', { 'Package id 1': 66000, 'Core 0': 60000 });
    expect(await readLinuxCpuTemp(join(root, 'hwmon'))).toBe(66);
    await rm(join(root, 'hwmon'), { recursive: true });
    await chip(0, 'zenpower', { Tdie: 72125, Tctl: 72125 });
    expect(await readLinuxCpuTemp(join(root, 'hwmon'))).toBe(72.1);
  });

  it('no known sensor (a cloud VM) or no folder: null', async () => {
    await chip(0, 'nvme', { Composite: 40000 });
    expect(await readLinuxCpuTemp(join(root, 'hwmon'))).toBeNull();
    expect(await readLinuxCpuTemp(join(root, 'nowhere'))).toBeNull();
  });
});

describe('the CPU power on Linux (RAPL)', () => {
  it('the energy between two readings over the time: the first is null, the subdomain does not count twice', async () => {
    vi.useFakeTimers({ now: 1_000_000, toFake: ['Date'] });
    await rapl('intel-rapl:0', 1_000_000_000);
    await rapl('intel-rapl:0:0', 500_000_000);
    const read = createRaplReader(join(root, 'powercap'));
    expect(await read()).toBeNull();
    vi.setSystemTime(1_030_000);
    await rapl('intel-rapl:0', 1_000_000_000 + 30 * 280_000_000);
    await rapl('intel-rapl:0:0', 900_000_000);
    expect(await read()).toBe(280);
  });

  it('the counter that wraps around counts the turn', () => {
    expect(watts({ uj: 999_000_000, max: 1_000_000_000, at: 0 }, { uj: 9_000_000, max: 1_000_000_000, at: 10_000 })).toBe(1);
    expect(watts({ uj: 10, max: 0, at: 0 }, { uj: 5, max: 0, at: 1000 })).toBeNull();
  });

  it('only root can read it (no udev rule yet): null, no error', async () => {
    if (process.getuid?.() === 0) return;
    await rapl('intel-rapl:0', 1_000);
    await chmod(join(root, 'powercap', 'intel-rapl:0', 'energy_uj'), 0o400 & 0o000);
    const sensors = createLinuxCpuSensors({ hwmon: join(root, 'hwmon'), powercap: join(root, 'powercap') });
    expect(await sensors()).toEqual({ tempC: null, powerW: null });
    expect(await sensors()).toEqual({ tempC: null, powerW: null });
  });
});
