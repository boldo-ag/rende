/**
 * A MÁQUINA — o que o agente conta no `hello`: o sistema, o nome e as placas de vídeo.
 *
 * As GPUs saem de comandos do sistema, cada um com tempo máximo de 15 s (um driver travado não
 * segura o agente): `system_profiler` no macOS, `nvidia-smi` nas torres (Windows) e nas VMs (Linux),
 * e, no Windows sem `nvidia-smi`, o PowerShell. Não achou nada: a lista vai vazia, e o agente roda
 * mesmo assim — a GPU é informação para a tela, não condição para renderizar.
 */

import { execFile } from 'node:child_process';

import type { AgentOs } from '../src/lib/agent/protocol';

import type { Platform } from './config';

export function agentOs(platform: Platform): AgentOs {
  return platform === 'darwin' ? 'macos' : platform === 'win32' ? 'windows' : 'linux';
}

/** Roda um comando e devolve o stdout, ou `null` (não existe, falhou, demorou). */
export type CommandRunner = (command: string, args: readonly string[], timeoutMs: number) => Promise<string | null>;

export const runCommand: CommandRunner = (command, args, timeoutMs) =>
  new Promise((resolve) => {
    execFile(command, [...args], { timeout: timeoutMs, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
      resolve(error === null ? String(stdout) : null);
    });
  });

/** `nvidia-smi --query-gpu=name --format=csv,noheader`: uma placa por linha. */
export function parseNvidiaSmi(text: string): string[] {
  return text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !/^(No devices|NVIDIA-SMI has failed)/iu.test(line));
}

/** `system_profiler SPDisplaysDataType -json`: o modelo de cada placa (no Apple Silicon, o chip). */
export function parseSystemProfiler(text: string): string[] {
  try {
    const data = JSON.parse(text) as { SPDisplaysDataType?: Array<{ sppci_model?: unknown; _name?: unknown }> };
    return (data.SPDisplaysDataType ?? [])
      .map((item) => (typeof item.sppci_model === 'string' ? item.sppci_model : typeof item._name === 'string' ? item._name : ''))
      .map((name) => name.trim())
      .filter((name) => name !== '');
  } catch {
    return [];
  }
}

/** O nome de cada `Win32_VideoController`, sem os adaptadores de mentira da Microsoft (área remota, básico). */
export function parseWindowsVideoControllers(text: string): string[] {
  return text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !/^Microsoft /iu.test(line));
}

const GPU_TIMEOUT_MS = 15_000;

export async function detectGpus(platform: Platform, run: CommandRunner = runCommand): Promise<string[]> {
  if (platform === 'darwin') {
    const text = await run('/usr/sbin/system_profiler', ['SPDisplaysDataType', '-json'], GPU_TIMEOUT_MS);
    return text === null ? [] : parseSystemProfiler(text);
  }
  const smi = await run('nvidia-smi', ['--query-gpu=name', '--format=csv,noheader'], GPU_TIMEOUT_MS);
  if (smi !== null) {
    const names = parseNvidiaSmi(smi);
    if (names.length > 0) return names;
  }
  if (platform === 'win32') {
    const text = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '(Get-CimInstance Win32_VideoController).Name'], GPU_TIMEOUT_MS);
    return text === null ? [] : parseWindowsVideoControllers(text);
  }
  return [];
}
