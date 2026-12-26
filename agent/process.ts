/**
 * RODAR O C4D — o processo, o log da tarefa e a morte da árvore inteira.
 *
 * ENTRADA FECHADA: o `c4dpy` sem a variável da licença pergunta no terminal e fica esperando para
 * sempre; com a entrada fechada, não há o que esperar. A SAÍDA (stdout e stderr) vai linha a linha
 * para o arquivo de log da tarefa, para quem quer classificar as linhas (`log-lines.ts`) e para um
 * buffer com o fim do log — o que vai no `fail` (sem as linhas de "Progress: N%", que enchem 8 KB
 * sem dizer nada).
 *
 * O AMBIENTE do C4D é o do agente MENOS as variáveis do Rende (`RENDE_*`, inclusive
 * `RENDE_AGENT_TOKEN`) e as do banco: o token nunca chega ao C4D, a plugin nenhum, a relatório de
 * travamento nenhum.
 *
 * MATAR = A ÁRVORE INTEIRA, e nada de processo do C4D órfão depois de cancelar, falhar ou sair:
 *   - macOS e Linux: o C4D nasce num grupo de processos próprio (`detached` faz `setsid`). Matar é
 *     mandar o sinal para o grupo — TERM primeiro (o C4D devolve a licença do Redshift), KILL depois
 *     de 5 s —, e também para cada descendente da foto tirada pelo `ps` ANTES, que pega o filho que
 *     trocou de grupo. Quando o C4D sai sozinho, o que sobrou no grupo também morre.
 *   - Windows: `taskkill /PID … /T /F`.
 */

import { execFile, execFileSync, spawn } from 'node:child_process';
import { createWriteStream, type WriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { StringDecoder } from 'node:string_decoder';

import { sleep } from './backoff';
import type { LaunchSpec } from './c4d';
import { isNoise } from './log-lines';

export interface ProcessResult {
  /** O código de saída; `null` quando saiu por sinal (ou nem começou). */
  readonly exitCode: number | null;
  readonly signal: string | null;
  /** Do lançamento até sair. */
  readonly seconds: number;
  /** Por que o agente matou (`kill(reason)`), ou `null` se ele saiu sozinho. */
  readonly killedBecause: string | null;
  /** O processo nem começou (executável que não existe, permissão). */
  readonly spawnError: string | null;
}

export interface RunningProcess {
  readonly pid: number | undefined;
  readonly done: Promise<ProcessResult>;
  /** Mata a árvore inteira (uma vez só; as chamadas seguintes esperam a primeira). */
  kill(reason: string): Promise<void>;
  /** O fim do log, sem as linhas de progresso. */
  tail(maxChars: number): string;
  /** A última linha que não é ruído. */
  lastLine(): string | null;
}

export interface StartOptions {
  readonly logFile: string;
  /** Linhas escritas no topo do log (o comando, a pasta). */
  readonly header?: readonly string[];
  readonly onLine?: (line: string) => void;
  /** Quanto do fim do log guardar na memória. Padrão: 64 KB. */
  readonly tailChars?: number;
  readonly platform?: NodeJS.Platform;
}

/** As variáveis que NÃO vão para o C4D. */
export function childEnv(base: Readonly<Record<string, string | undefined>>, extra: Readonly<Record<string, string>>): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(base)) {
    if (/^RENDE_/iu.test(name) || /^(DATABASE_URL|POSTGRES_.*|CONTA_.*)$/iu.test(name)) continue;
    env[name] = value;
  }
  return { ...env, ...extra };
}

// ─────────────────────────────── A árvore ───────────────────────────────

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function groupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function signalQuietly(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal);
  } catch {
    // Já saiu.
  }
}

function run(command: string, args: readonly string[], timeoutMs = 10_000): Promise<string> {
  return new Promise((resolve) => {
    execFile(command, [...args], { timeout: timeoutMs, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (_error, stdout) => resolve(String(stdout ?? '')));
  });
}

/** Os descendentes de `root` (filhos, netos…), pela tabela do `ps`. */
export function descendantsFrom(table: string, root: number): number[] {
  const children = new Map<number, number[]>();
  for (const line of table.split('\n')) {
    const [pidText, ppidText] = line.trim().split(/\s+/u);
    const pid = Number(pidText);
    const ppid = Number(ppidText);
    if (!Number.isInteger(pid) || !Number.isInteger(ppid) || pid <= 0) continue;
    const list = children.get(ppid) ?? [];
    list.push(pid);
    children.set(ppid, list);
  }
  const out: number[] = [];
  const queue = [...(children.get(root) ?? [])];
  while (queue.length > 0) {
    const pid = queue.shift() as number;
    if (out.includes(pid)) continue;
    out.push(pid);
    queue.push(...(children.get(pid) ?? []));
  }
  return out;
}

async function killPosixTree(pid: number, graceMs: number): Promise<void> {
  const tree = descendantsFrom(await run('ps', ['-A', '-o', 'pid=,ppid=']), pid);
  const everyone = (): boolean => groupAlive(pid) || alive(pid) || tree.some(alive);
  signalQuietly(-pid, 'SIGTERM');
  for (const child of tree) signalQuietly(child, 'SIGTERM');
  for (let waited = 0; waited < graceMs && everyone(); waited += 100) await sleep(100);
  if (!everyone()) return;
  signalQuietly(-pid, 'SIGKILL');
  for (const child of [pid, ...tree]) signalQuietly(child, 'SIGKILL');
  for (let waited = 0; waited < 3000 && everyone(); waited += 100) await sleep(100);
}

async function killWindowsTree(pid: number): Promise<void> {
  await run('taskkill', ['/PID', String(pid), '/T', '/F']);
  for (let waited = 0; waited < 5000 && alive(pid); waited += 100) await sleep(100);
}

/** Mata o processo e tudo o que nasceu dele. */
export async function killTree(pid: number, platform: NodeJS.Platform = process.platform, graceMs = 5000): Promise<void> {
  if (platform === 'win32') await killWindowsTree(pid);
  else await killPosixTree(pid, graceMs);
}

/**
 * Na saída às pressas do agente (o segundo Ctrl-C, o `exit`): KILL no grupo, sem esperar. Tudo
 * síncrono — no `exit` do processo, nada assíncrono chega a rodar (no Windows, o `taskkill` espera
 * até 5 s).
 */
export function killTreeNow(pid: number, platform: NodeJS.Platform = process.platform): void {
  if (platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 5000, stdio: 'ignore' });
    } catch {
      // Já tinha saído, ou o agente está saindo de vez: não há mais o que fazer.
    }
    return;
  }
  signalQuietly(-pid, 'SIGKILL');
  signalQuietly(pid, 'SIGKILL');
}

// ─────────────────────────────── Rodar ───────────────────────────────

/** Os processos do C4D vivos agora (para a saída às pressas do agente). */
export const runningPids = new Set<number>();

export function startProcess(spec: LaunchSpec, options: StartOptions): RunningProcess {
  const platform = options.platform ?? process.platform;
  const tailLimit = options.tailChars ?? 64 * 1024;
  const started = Date.now();
  const tailLines: string[] = [];
  let tailSize = 0;
  let last: string | null = null;
  let killedBecause: string | null = null;
  let killing: Promise<void> | null = null;
  let log: WriteStream | null = null;
  const pending: string[] = [...(options.header ?? [])];

  // O log nasce assim que a pasta existe; o que chega antes espera na fila.
  void mkdir(dirname(options.logFile), { recursive: true })
    .then(() => {
      log = createWriteStream(options.logFile, { flags: 'a' });
      log.on('error', () => undefined);
      for (const line of pending.splice(0)) log.write(`${line}\n`);
    })
    .catch(() => undefined);

  const record = (line: string): void => {
    if (log === null) pending.push(line);
    else log.write(`${line}\n`);
    if (!isNoise(line)) {
      last = line.trim();
      tailLines.push(line);
      tailSize += line.length + 1;
      while (tailSize > tailLimit && tailLines.length > 1) tailSize -= (tailLines.shift() as string).length + 1;
    }
    options.onLine?.(line);
  };

  const child = spawn(spec.command, [...spec.args], {
    cwd: spec.cwd,
    // O `ProcessEnv` do Next exige `NODE_ENV`; para o C4D, o ambiente é só um dicionário.
    env: childEnv(process.env, spec.env) as NodeJS.ProcessEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: platform !== 'win32',
    windowsHide: true,
  });
  if (child.pid !== undefined) runningPids.add(child.pid);

  const splitter = (stream: NodeJS.ReadableStream | null): (() => void) => {
    const decoder = new StringDecoder('utf8');
    let rest = '';
    stream?.on('data', (chunk: Buffer) => {
      const parts = (rest + decoder.write(chunk)).split(/\r\n|\n|\r/u);
      rest = parts.pop() ?? '';
      for (const line of parts) record(line);
    });
    return () => {
      const final = rest + decoder.end();
      rest = '';
      if (final !== '') record(final);
    };
  };
  const flushOut = splitter(child.stdout);
  const flushErr = splitter(child.stderr);

  let exited = false;
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
  const done = new Promise<ProcessResult>((resolve) => {
    let settled = false;
    const finish = (result: Omit<ProcessResult, 'seconds' | 'killedBecause'>): void => {
      if (settled) return;
      settled = true;
      if (child.pid !== undefined) runningPids.delete(child.pid);
      flushOut();
      flushErr();
      const seconds = Math.round((Date.now() - started) / 100) / 10;
      const outcome: ProcessResult = { ...result, seconds, killedBecause };
      const closing: WriteStream | null = log;
      if (closing === null) resolve(outcome);
      else closing.end(() => resolve(outcome));
    };
    child.once('error', (error) => {
      exited = true;
      finish({ exitCode: null, signal: null, spawnError: error.message });
    });
    child.once('exit', (code, signal) => {
      exited = true;
      const after = async (): Promise<void> => {
        if (killing !== null) await killing;
        else if (child.pid !== undefined && platform !== 'win32' && groupAlive(child.pid)) {
          // Saiu sozinho, mas deixou alguém no grupo (um filho segurando a saída): morre junto.
          record('[rende-agent] Cinema 4D exited and left processes behind; stopping them.');
          await killTree(child.pid, platform, 2000);
        }
        // O resto da saída chega pelos canos; quem ainda os segura já morreu.
        await Promise.race([closed, sleep(2000)]);
        finish({ exitCode: code, signal, spawnError: null });
      };
      void after();
    });
  });

  return {
    pid: child.pid,
    done,
    kill(reason: string): Promise<void> {
      if (killing !== null) return killing;
      // Depois que o processo saiu, o pid pode ser de outro: quem limpa o grupo é o fim acima.
      if (exited || child.pid === undefined) return Promise.resolve();
      killedBecause = reason;
      killing = killTree(child.pid, platform);
      return killing;
    },
    tail(maxChars: number): string {
      const text = tailLines.join('\n');
      return text.length > maxChars ? text.slice(-maxChars) : text;
    },
    lastLine: () => last,
  };
}
