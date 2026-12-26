/**
 * A TEMPERATURA E O CONSUMO DA CPU NO LINUX (20/11/2026) — sem programa a mais: o próprio kernel dá os dois.
 * As torres saíram do Windows (e do LibreHardwareMonitor), e a página da máquina ficou sem a CPU.
 *
 * A TEMPERATURA vem do `/sys/class/hwmon`: no Ryzen e no Threadripper, o `k10temp` (o sensor "Tctl"; o
 * `zenpower`, se estiver no lugar dele, chama de "Tdie"); no Intel, o `coretemp` ("Package id 0", o maior
 * entre os processadores). Em milésimos de grau. Nas VMs da nuvem, quase sempre não há sensor: `null`.
 *
 * O CONSUMO vem do RAPL (`/sys/class/powercap/intel-rapl:N/energy_uj`, o AMD também usa esse nome): um
 * contador de energia em microjoules. O consumo é a diferença entre duas leituras dividida pelo tempo
 * entre elas, então a primeira leitura vai `null`. O contador volta a zero em `max_energy_range_uj`. Desde
 * 2020 o arquivo é só do root (um ataque que lia a energia para adivinhar dados): o `install/linux` dá a
 * leitura ao usuário do agente (uma regra do udev, `rende-rapl.rules`). Sem ela, o consumo vai `null`.
 *
 * Nada aqui lança: o que não dá para ler volta `null`.
 */

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const HWMON_ROOT = '/sys/class/hwmon';
export const POWERCAP_ROOT = '/sys/class/powercap';

async function text(path: string): Promise<string | null> {
  try {
    return (await readFile(path, 'utf8')).trim();
  } catch {
    return null;
  }
}

async function list(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).sort();
  } catch {
    return [];
  }
}

/** Os sensores de um `hwmonN`: o rótulo (ou o nome do arquivo, `temp1`) e a temperatura em °C. */
async function temps(dir: string): Promise<{ readonly label: string; readonly c: number }[]> {
  const found: { label: string; c: number }[] = [];
  for (const file of await list(dir)) {
    const match = /^(temp\d+)_input$/u.exec(file);
    if (match === null) continue;
    const raw = Number(await text(join(dir, file)));
    if (!Number.isFinite(raw) || raw <= 0) continue;
    found.push({ label: (await text(join(dir, `${match[1]}_label`))) ?? (match[1] as string), c: raw / 1000 });
  }
  return found;
}

/** A temperatura do processador em °C (uma casa), ou `null` sem sensor conhecido. */
export async function readLinuxCpuTemp(root = HWMON_ROOT): Promise<number | null> {
  const chips: { readonly name: string; readonly temps: { readonly label: string; readonly c: number }[] }[] = [];
  for (const entry of await list(root)) {
    const dir = join(root, entry);
    const name = await text(join(dir, 'name'));
    if (name !== null) chips.push({ name, temps: await temps(dir) });
  }
  const pick = (chip: string, labels: readonly string[]): number | null => {
    const values = chips
      .filter((item) => item.name === chip)
      .flatMap((item) => {
        for (const label of labels) {
          const sensor = item.temps.find((temp) => temp.label === label);
          if (sensor !== undefined) return [sensor.c];
        }
        return item.temps[0] === undefined ? [] : [item.temps[0].c];
      });
    return values.length === 0 ? null : Math.round(Math.max(...values) * 10) / 10;
  };
  return pick('k10temp', ['Tctl', 'Tdie']) ?? pick('zenpower', ['Tdie', 'Tctl']) ?? pick('coretemp', ['Package id 0', 'Package id 1']);
}

interface EnergySample {
  readonly uj: number;
  readonly max: number;
  readonly at: number;
}

/** Os pacotes do RAPL (`intel-rapl:0`, `intel-rapl:1`…: só o processador inteiro, sem os subdomínios `:0:0`). */
async function readEnergy(root: string): Promise<Map<string, EnergySample> | null> {
  const samples = new Map<string, EnergySample>();
  for (const entry of await list(root)) {
    if (!/^intel-rapl:\d+$/u.test(entry)) continue;
    // Sem a regra do udev, o arquivo não abre (`null`, e não 0: o `Number(null)` daria 0).
    const raw = await text(join(root, entry, 'energy_uj'));
    const uj = raw === null || raw === '' ? Number.NaN : Number(raw);
    if (!Number.isFinite(uj)) return null;
    const max = Number(await text(join(root, entry, 'max_energy_range_uj')));
    samples.set(entry, { uj, max: Number.isFinite(max) && max > 0 ? max : 0, at: Date.now() });
  }
  return samples.size === 0 ? null : samples;
}

/** O consumo entre duas amostras do mesmo pacote, em W (o contador que voltou a zero conta a volta). */
export function watts(before: EnergySample, after: EnergySample): number | null {
  const seconds = (after.at - before.at) / 1000;
  if (seconds <= 0) return null;
  let delta = after.uj - before.uj;
  if (delta < 0) {
    if (before.max <= 0) return null;
    delta += before.max;
  }
  return delta / 1e6 / seconds;
}

/** O leitor do consumo: guarda a amostra anterior. A primeira leitura (e o RAPL que não abre) dá `null`. */
export function createRaplReader(root = POWERCAP_ROOT): () => Promise<number | null> {
  let previous: Map<string, EnergySample> | null = null;
  return async () => {
    const now = await readEnergy(root);
    const before = previous;
    previous = now;
    if (now === null || before === null) return null;
    let total = 0;
    for (const [name, sample] of now) {
      const old = before.get(name);
      if (old === undefined) return null;
      const value = watts(old, sample);
      if (value === null) return null;
      total += value;
    }
    return Math.round(total * 10) / 10;
  };
}

/** A temperatura e o consumo da CPU no Linux, no formato do LibreHardwareMonitor do Windows. */
export function createLinuxCpuSensors(roots: { readonly hwmon?: string; readonly powercap?: string } = {}): () => Promise<{ readonly tempC: number | null; readonly powerW: number | null }> {
  const power = createRaplReader(roots.powercap);
  return async () => {
    const [tempC, powerW] = await Promise.all([readLinuxCpuTemp(roots.hwmon), power()]);
    return { tempC, powerW };
  };
}
