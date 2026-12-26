/**
 * O ESTADO DA MÁQUINA (marco 9) — o que o agente manda a cada 30 s para a página da máquina e para os
 * alertas: as placas (`nvidia-smi`: temperatura, uso, memória de vídeo, consumo, driver), a CPU (o uso
 * desde a leitura anterior, pelos tempos do `os.cpus()`), a memória, o disco da pasta de trabalho e há
 * quanto tempo a máquina está ligada.
 *
 * A TEMPERATURA DA CPU (15/10/2026): o Windows não a dá sem um programa a mais. Nas torres roda o
 * LibreHardwareMonitor (0.9.6, com o servidor web dele na porta 8085, aberto no boot por uma tarefa
 * agendada), e o agente lê o `data.json` dele: a temperatura do pacote e o consumo. Sem ele, os dois vão
 * `null`.
 *
 * O CONSERTO DE 17/10/2026 (0.17.1): a temperatura chegava sempre vazia nas duas torres. Na 0.9.6 o
 * `RawValue` é TEXTO, formatado no idioma do Windows ("74,3 °C"), e só as versões depois dela mandam número;
 * agora vale os dois (e o `Value`, se o `RawValue` faltar). E a 0.9.6 não tem a opção "só localhost": com o IP
 * da rede escolhido no programa, o `127.0.0.1` não responde — o agente tenta também os IPs da própria máquina
 * e guarda o endereço que respondeu.
 *
 * NO LINUX (20/11/2026, `linux-sensors.ts`): o kernel dá a temperatura (`/sys/class/hwmon`) e o consumo
 * (o RAPL), sem programa a mais. As torres são todas Linux desde 20/11/2026.
 *
 * Sem `nvidia-smi` (o Mac), as placas vão vazias; cada número que a placa não disse vai `null`. Nada
 * aqui segura o agente: o `nvidia-smi` tem 15 s, o LibreHardwareMonitor 3 s, e o que falha volta vazio.
 */

import { statfs } from 'node:fs/promises';
import { cpus, freemem, networkInterfaces, totalmem, uptime } from 'node:os';

import type { GpuTelemetry, MachineTelemetry } from '../src/lib/agent/protocol';

import type { Platform } from './config';
import { createLinuxCpuSensors } from './linux-sensors';
import { runCommand, type CommandRunner } from './system';

const GPU_QUERY = 'index,name,temperature.gpu,utilization.gpu,memory.used,memory.total,power.draw,driver_version';
const SMI_TIMEOUT_MS = 15_000;

/** O servidor web do LibreHardwareMonitor na própria torre (Options > Remote Web Server, porta padrão). */
export const SENSORS_URL = 'http://127.0.0.1:8085/data.json';
const SENSORS_TIMEOUT_MS = 3_000;

/**
 * Os nomes do sensor da temperatura do processador inteiro, na ordem de preferência: o Intel chama de
 * "CPU Package"; o Ryzen, de "Core (Tctl/Tdie)" (ou "Tctl"/"Tdie"). Sem nenhum, a maior das temperaturas.
 */
const CPU_TEMP_NAMES = ['CPU Package', 'Core (Tctl/Tdie)', 'Core (Tctl)', 'Tctl', 'Tdie', 'Package', 'Core Max'];
const CPU_POWER_NAMES = ['CPU Package', 'Package'];

interface SensorNode {
  readonly Text?: unknown;
  readonly Type?: unknown;
  readonly RawValue?: unknown;
  readonly HardwareId?: unknown;
  readonly Children?: unknown;
}

/**
 * O número de um sensor: o número cru (as versões depois da 0.9.6) ou o texto formatado da 0.9.6, no idioma do
 * Windows ("74,3 °C", "142.3 W"). `null` para o que não é número.
 */
export function sensorNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const match = /-?\d+(?:[.,]\d+)?/u.exec(value);
  if (match === null) return null;
  const number = Number(match[0].replace(',', '.'));
  return Number.isFinite(number) ? number : null;
}

/** Os sensores (nome, tipo, valor) dos processadores (`/amdcpu/…`, `/intelcpu/…`) no `data.json`. */
function cpuSensors(node: SensorNode, hardware: string | null, found: { name: string; type: string; value: number }[]): void {
  const here = typeof node.HardwareId === 'string' ? node.HardwareId : hardware;
  const value = sensorNumber(node.RawValue) ?? sensorNumber((node as { Value?: unknown }).Value);
  if (typeof node.Type === 'string' && value !== null && here !== null && /^\/(amd|intel)cpu\//u.test(here)) {
    found.push({ name: typeof node.Text === 'string' ? node.Text : '', type: node.Type, value });
  }
  if (Array.isArray(node.Children)) for (const child of node.Children as SensorNode[]) cpuSensors(child, here, found);
}

/** A temperatura e o consumo do processador no `data.json` do LibreHardwareMonitor. */
export function parseCpuSensors(json: unknown): { readonly tempC: number | null; readonly powerW: number | null } {
  const found: { name: string; type: string; value: number }[] = [];
  if (json !== null && typeof json === 'object') cpuSensors(json as SensorNode, null, found);
  const pick = (type: string, names: readonly string[], fallbackMax: boolean): number | null => {
    const ofType = found.filter((sensor) => sensor.type === type);
    for (const name of names) {
      const sensor = ofType.find((item) => item.name === name);
      if (sensor !== undefined) return Math.round(sensor.value * 10) / 10;
    }
    if (!fallbackMax || ofType.length === 0) return null;
    return Math.round(Math.max(...ofType.map((sensor) => sensor.value)) * 10) / 10;
  };
  return { tempC: pick('Temperature', CPU_TEMP_NAMES, true), powerW: pick('Power', CPU_POWER_NAMES, false) };
}

/** Os endereços onde o LibreHardwareMonitor pode estar: o `127.0.0.1` e os IPv4 da própria máquina (no máximo 4). */
export function sensorUrls(interfaces: ReturnType<typeof networkInterfaces> = networkInterfaces()): string[] {
  const own = Object.values(interfaces)
    .flatMap((list) => list ?? [])
    .filter((address) => address.family === 'IPv4' && !address.internal)
    .map((address) => `http://${address.address}:8085/data.json`);
  return [SENSORS_URL, ...own].slice(0, 5);
}

/** O endereço que respondeu da última vez: é o primeiro a tentar. */
let workingUrl: string | null = null;

async function fetchSensors(url: string): Promise<unknown> {
  const response = await fetch(url, { signal: AbortSignal.timeout(SENSORS_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

/** Lê o LibreHardwareMonitor da torre; sem ele (desligado, outra porta), os dois `null`. */
export async function readCpuSensors(urls: readonly string[] = sensorUrls()): Promise<{ readonly tempC: number | null; readonly powerW: number | null }> {
  const order = workingUrl === null ? urls : [workingUrl, ...urls.filter((url) => url !== workingUrl)];
  for (const url of order) {
    try {
      const reading = parseCpuSensors(await fetchSensors(url));
      workingUrl = url;
      return reading;
    } catch {
      // O próximo endereço.
    }
  }
  workingUrl = null;
  return { tempC: null, powerW: null };
}

/** Um número do `nvidia-smi` (`[N/A]`, `[Not Supported]` e vazio viram `null`). */
function smiNumber(text: string | undefined): number | null {
  if (text === undefined) return null;
  const value = Number(text.trim());
  return text.trim() === '' || !Number.isFinite(value) ? null : value;
}

/** `nvidia-smi --query-gpu=… --format=csv,noheader,nounits`: uma placa por linha. */
export function parseGpuTelemetry(text: string): GpuTelemetry[] {
  return text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !/^(No devices|NVIDIA-SMI has failed)/iu.test(line))
    .map((line) => line.split(',').map((part) => part.trim()))
    .filter((parts) => parts.length >= 8 && smiNumber(parts[0]) !== null)
    .map((parts) => ({
      index: smiNumber(parts[0]) ?? 0,
      name: (parts[1] ?? '').slice(0, 255),
      tempC: smiNumber(parts[2]),
      utilPct: smiNumber(parts[3]),
      memUsedMB: smiNumber(parts[4]),
      memTotalMB: smiNumber(parts[5]),
      powerW: smiNumber(parts[6]),
      driver: (parts[7] ?? '').slice(0, 64) || null,
    }));
}

interface CpuTimes {
  readonly idle: number;
  readonly total: number;
}

function cpuTimes(list: ReturnType<typeof cpus>): CpuTimes {
  let idle = 0;
  let total = 0;
  for (const cpu of list) {
    idle += cpu.times.idle;
    total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.irq + cpu.times.idle;
  }
  return { idle, total };
}

/** O uso da CPU entre duas leituras (%), ou `null` sem a anterior. */
export function cpuUsage(before: CpuTimes | null, after: CpuTimes): number | null {
  if (before === null) return null;
  const total = after.total - before.total;
  if (total <= 0) return null;
  return Math.round(Math.min(100, Math.max(0, (1 - (after.idle - before.idle) / total) * 100)) * 10) / 10;
}

export interface TelemetryOptions {
  readonly platform: Platform;
  readonly workDir: string;
  readonly run?: CommandRunner;
  /** A temperatura e o consumo da CPU (o LibreHardwareMonitor no Windows, o kernel no Linux); o teste troca. */
  readonly cpuSensors?: () => Promise<{ readonly tempC: number | null; readonly powerW: number | null }>;
}

/** O coletor: guarda a leitura anterior da CPU para o uso entre uma e outra. */
export function createTelemetry(options: TelemetryOptions): () => Promise<MachineTelemetry> {
  const run = options.run ?? runCommand;
  const sensors =
    options.cpuSensors ?? (options.platform === 'win32' ? () => readCpuSensors() : options.platform === 'linux' ? createLinuxCpuSensors() : async () => ({ tempC: null, powerW: null }));
  let previous: CpuTimes | null = null;
  return async () => {
    const [smi, cpuSensorsNow] = await Promise.all([
      options.platform === 'darwin' ? null : run('nvidia-smi', [`--query-gpu=${GPU_QUERY}`, '--format=csv,noheader,nounits'], SMI_TIMEOUT_MS),
      sensors(),
    ]);
    const list = cpus();
    const now = cpuTimes(list);
    const usagePct = cpuUsage(previous, now);
    previous = now;
    let disk: MachineTelemetry['disk'] = { path: options.workDir, totalBytes: null, freeBytes: null };
    try {
      const info = await statfs(options.workDir);
      disk = { path: options.workDir, totalBytes: Number(info.blocks) * Number(info.bsize), freeBytes: Number(info.bavail) * Number(info.bsize) };
    } catch {
      // O sistema não diz: o disco vai sem os números.
    }
    return {
      gpus: smi === null ? [] : parseGpuTelemetry(smi),
      cpu: { model: list[0]?.model.trim().slice(0, 255) ?? null, cores: list.length, usagePct, tempC: cpuSensorsNow.tempC, powerW: cpuSensorsNow.powerW },
      memory: { totalMB: Math.round(totalmem() / 1024 / 1024), freeMB: Math.round(freemem() / 1024 / 1024) },
      disk,
      uptimeSeconds: Math.round(uptime()),
    };
  };
}
