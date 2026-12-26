/**
 * A MANUTENÇÃO PELO PAINEL (marco 9) — o laço do estado da máquina. A cada 30 s, renderizando ou não, o
 * agente manda o estado (`telemetry.ts`: as placas, a CPU, a memória, o disco) para `/api/agent/status`,
 * e a resposta traz o que o admin pediu:
 *
 *   - `update` ("Update agent"): o cliente da API já avisa (`onUpdate`, `update.ts`);
 *   - `restart` ("Restart machine"): `onRestart` — o agente para tudo na hora, como no Ctrl-C, e
 *     `runAgent` reinicia o computador (`restartComputer`). A tarefa agendada religa o agente depois do
 *     boot, e o `hello` dele apaga o pedido;
 *   - `clean` ("Clean cache"): apaga o cache sem uso e os crashes velhos do C4D (`disk.ts`), e o próximo
 *     estado — que sai na hora — diz quanto liberou;
 *   - `sendLog` ("Show agent log"): o próximo estado, que sai na hora, leva o fim do log do agente.
 *
 * O servidor de antes não tem a rota: o laço só começa quando o `hello` diz `maintenance`. Uma queda da
 * rede não para nada: o próximo estado tenta de novo.
 */

import { execFile } from 'node:child_process';
import { open } from 'node:fs/promises';

import { AGENT_LOG_BYTES, type MachineTelemetry, type StatusRequestInput } from '../src/lib/agent/protocol';

import type { AgentApi } from './api';
import { sleep } from './backoff';
import type { Platform } from './config';
import { cleanCache, formatBytes, type FreeBytes } from './disk';
import { describe, type Logger } from './logger';

/** De quanto em quanto tempo o estado vai. */
export const STATUS_EVERY_MS = 30_000;

/** O fim de um arquivo de texto, até `maxBytes`, começando numa linha inteira. */
export async function readTail(path: string, maxBytes = AGENT_LOG_BYTES): Promise<string> {
  const handle = await open(path, 'r');
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - maxBytes);
    const buffer = Buffer.alloc(size - start);
    await handle.read(buffer, 0, buffer.length, start);
    const text = buffer.toString('utf8');
    if (start === 0) return text;
    const cut = text.indexOf('\n');
    return cut < 0 ? text : text.slice(cut + 1);
  } finally {
    await handle.close();
  }
}

/**
 * O comando que reinicia o computador, ou `null` onde o agente não reinicia nada (o Mac de dev). No Linux
 * vai com `sudo -n` (04/12/2026): o agente das torres roda como o usuário dele, e o `systemctl reboot` sem
 * sessão aberta é recusado — o "Restart machine" parava o agente e a torre não reiniciava. O
 * `install/linux` dá ao usuário do agente só esse comando sem senha; como root (as VMs), o `sudo` só passa.
 */
export function restartCommand(platform: Platform): { readonly command: string; readonly args: readonly string[] } | null {
  if (platform === 'win32') return { command: 'shutdown.exe', args: ['/r', '/t', '10', '/c', 'Rende: restart asked from the panel', '/d', 'p:0:0'] };
  if (platform === 'linux') return { command: 'sudo', args: ['-n', 'systemctl', 'reboot'] };
  return null;
}

/** Reinicia o computador (o Windows espera 10 s). Lança com a frase quando o sistema recusa. */
export function restartComputer(platform: Platform): Promise<void> {
  const target = restartCommand(platform);
  if (target === null) return Promise.reject(new Error('this agent does not restart the computer here'));
  return new Promise((resolve, reject) => {
    execFile(target.command, [...target.args], { timeout: 30_000, windowsHide: true }, (error, _stdout, stderr) => {
      if (error === null) resolve();
      else reject(new Error(`${target.command} failed: ${String(stderr).trim() || error.message}`));
    });
  });
}

/**
 * O código de saída de "devolvi a licença" (marco 11): o serviço da VM (`RestartPreventExitStatus=76`,
 * `src/lib/cloud/setup-script.ts`) não religa o agente, e o worker apaga a VM.
 */
export const EXIT_RELEASED = 76;

/** Onde mora o `mx1` no Linux (ele só funciona de dentro da pasta dele). */
export const MX1_DIR = '/opt/maxon/maxon_app/bin';

/**
 * Devolve a licença da Maxon desta máquina e sai da conta (`mx1 license release` e `mx1 user logout`,
 * marco 11). Só no Linux, a VM da nuvem: as torres e o Mac usam a licença de quem está logado nelas.
 */
export async function releaseMaxonLicense(platform: Platform, license: string): Promise<void> {
  if (platform !== 'linux') throw new Error('only a cloud machine (Linux) gives its license back from the panel');
  const run = (args: readonly string[]): Promise<string> =>
    new Promise((resolve, reject) => {
      execFile('./mx1', [...args], { cwd: MX1_DIR, timeout: 120_000 }, (error, stdout, stderr) => {
        if (error === null) resolve(String(stdout));
        else reject(new Error(`mx1 ${args.join(' ')} failed: ${String(stderr).trim() || String(stdout).trim() || error.message}`));
      });
    });
  await run(['license', 'release', license]);
  await run(['user', 'logout']).catch(() => '');
}

/**
 * Tenta pegar uma licença livre da conta da Maxon para esta máquina (`mx1 license assign`, 15/12/2026):
 * o agente chama quando o C4D diz que está sem licença. Só no Linux, onde mora o `mx1`. `true`: a
 * máquina tem a licença do C4D agora. O `assign` só pega licença LIVRE na conta: não tira de ninguém.
 */
export async function assignMaxonLicense(platform: Platform, license: string): Promise<boolean> {
  if (platform !== 'linux') return false;
  const run = (args: readonly string[]): Promise<string> =>
    new Promise((resolve) => {
      execFile('./mx1', [...args], { cwd: MX1_DIR, timeout: 120_000 }, (_error, stdout) => resolve(String(stdout)));
    });
  await run(['license', 'assign', license]);
  const list = await run(['license', 'list']);
  return list.split('\n').some((line) => line.includes('Cinema 4D Commercial') && / licensed\b/u.test(line));
}

export interface StatusLoopOptions {
  readonly api: AgentApi;
  readonly collect: () => Promise<MachineTelemetry>;
  readonly logger: Logger;
  /** O log do agente (`<workDir>/logs/agent.log`). */
  readonly logFile: string;
  readonly workDir: string;
  readonly prefsRoot: string | null;
  /** Para o laço (o agente parando, atualizando ou reiniciando). */
  readonly signal: AbortSignal;
  /** O admin pediu "Restart machine". */
  readonly onRestart: () => void;
  /** O admin pediu "Shut down" da máquina da nuvem (marco 11). */
  readonly onRelease?: () => void;
  readonly everyMs?: number;
  readonly free?: FreeBytes;
}

/** O laço do estado: manda, atende o que voltou e espera. Termina quando `signal` dispara. */
export async function statusLoop(options: StatusLoopOptions): Promise<void> {
  const { api, logger, signal } = options;
  if (api.status === undefined) return;
  let log: string | null = null;
  let cleaned: { requestedAt: string; freedBytes: number } | null = null;
  let handledClean: string | null = null;
  let failures = 0;
  while (!signal.aborted) {
    let now = false;
    try {
      const body: StatusRequestInput = { telemetry: await options.collect(), ...(log === null ? {} : { log }), ...(cleaned === null ? {} : { cleaned }) };
      const reply = await api.status(body);
      if (failures > 0) logger.info('the machine status goes again');
      failures = 0;
      log = null;
      cleaned = null;
      // O reinício para o agente (o `signal` dispara e o laço acaba); onde ele não reinicia, segue.
      if (reply.restart) options.onRestart();
      // "Shut down" da nuvem (marco 11): o agente para, devolve a licença e sai (`runAgent`).
      if (reply.release) options.onRelease?.();
      if (reply.clean !== null && reply.clean !== handledClean) {
        handledClean = reply.clean;
        const result = await cleanCache({ workDir: options.workDir, prefsRoot: options.prefsRoot, ...(options.free === undefined ? {} : { free: options.free }) });
        logger.info(`an admin asked to clean the cache: ${result.removed} item${result.removed === 1 ? '' : 's'} deleted${result.freedBytes === null ? '' : `, ${formatBytes(result.freedBytes)} freed`}`);
        cleaned = { requestedAt: reply.clean, freedBytes: result.freedBytes ?? 0 };
        now = true;
      }
      if (reply.sendLog) {
        log = await readTail(options.logFile).catch((error: unknown) => `(the agent could not read its log: ${describe(error)})`);
        now = true;
      }
    } catch (error) {
      failures += 1;
      if (failures === 1 || failures % 20 === 0) logger.warn(`could not send the machine status (${describe(error)})`);
    }
    if (!now) await sleep(options.everyMs ?? STATUS_EVERY_MS, signal);
  }
}
