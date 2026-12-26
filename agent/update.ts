/**
 * O AGENTE SE ATUALIZA SOZINHO (marco 8) — o "Update agent" do painel, para ninguém precisar entrar na
 * torre. O servidor avisa no `claim` e no sinal de vida (`update: true`); o agente para na hora (as
 * tarefas voltam para a fila como no Ctrl-C: o frame no meio é feito de novo depois, os prontos ficam),
 * e então:
 *
 *   1. baixa o executável novo de `/api/agent/download/<sistema>` (com o token da máquina) para
 *      `<executável>.new`, conferindo o tamanho;
 *   2. roda o novo com `--version`: ele tem que abrir e dizer `rende-agent X` (um download quebrado não
 *      substitui o que funciona);
 *   3. troca: o atual vira `rende-agent.old.exe` (o Windows deixa RENOMEAR o executável que está rodando,
 *      só não deixa apagar) e o novo ganha o nome dele;
 *   4. sai com `EXIT_UPDATE`. No Windows, a tarefa agendada "Rende Agent" o religa (ela confere a cada
 *      5 minutos e reinicia depois de uma falha); o `hello` do novo apaga o pedido no servidor.
 *
 * Só o executável compilado se troca (no `bun run agent/main.ts` de dev, o `execPath` é o Bun), e só
 * no Windows e no Linux. Deu errado em qualquer passo: o atual fica onde está, e o agente sai do mesmo
 * jeito — volta com a versão de antes, e o pedido some no `hello` (o admin vê a versão e tenta de novo).
 * O `.old` da troca anterior é apagado quando o agente liga (`removeOldExecutable`).
 */

import { spawn } from 'node:child_process';
import { chmod, open, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';

import type { Platform } from './config';
import { agentOs } from './system';

/** O código de saída de "atualizei, me liguem de novo" (`EX_TEMPFAIL`). */
export const EXIT_UPDATE = 75;

/** Os nomes de cada arquivo da troca, ao lado do executável. */
export function updatePaths(execPath: string): { readonly current: string; readonly incoming: string; readonly old: string } {
  const ext = extname(execPath);
  const base = basename(execPath, ext);
  const dir = dirname(execPath);
  return { current: execPath, incoming: join(dir, `${base}.new${ext}`), old: join(dir, `${base}.old${ext}`) };
}

/** O agente roda compilado (`rende-agent…`), e não pelo Bun de dev. */
export function isCompiledAgent(execPath: string): boolean {
  return basename(execPath).toLowerCase().startsWith('rende-agent');
}

/** O sistema em que o agente se troca sozinho (a tarefa agendada do Windows; no Linux, quem o roda). */
export function canSelfUpdate(platform: Platform, execPath: string): boolean {
  return (platform === 'win32' || platform === 'linux') && isCompiledAgent(execPath);
}

export interface UpdateOptions {
  readonly serverUrl: string;
  readonly token: string;
  readonly platform: Platform;
  readonly execPath: string;
  readonly userAgent: string;
  readonly fetch?: typeof fetch;
  /** Roda o executável novo com `--version` e devolve o que ele disse (os testes trocam). */
  readonly versionOf?: (path: string) => Promise<string>;
}

/** O que o executável diz com `--version` (a primeira linha), em até 30 s. */
export function runVersion(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(path, ['--version'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('the new agent did not answer --version in 30 s'));
    }, 30_000);
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out.split(/\r?\n/u)[0]?.trim() ?? '');
      else reject(new Error(`the new agent exited with code ${code ?? '?'} on --version`));
    });
  });
}

/** Baixa o executável novo para `target`, conferindo o tamanho. Devolve os bytes. */
async function download(options: UpdateOptions, target: string): Promise<number> {
  const fetchImpl = options.fetch ?? fetch;
  const os = agentOs(options.platform);
  const response = await fetchImpl(`${options.serverUrl}/api/agent/download/${os}`, {
    headers: { authorization: `Bearer ${options.token}`, 'user-agent': options.userAgent },
    signal: AbortSignal.timeout(30 * 60 * 1000),
  });
  if (!response.ok || response.body === null) throw new Error(`the server answered ${response.status} for the new agent`);
  const expected = Number(response.headers.get('content-length') ?? Number.NaN);
  const handle = await open(target, 'w');
  let bytes = 0;
  try {
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      await handle.write(chunk);
      bytes += chunk.length;
    }
  } finally {
    await handle.close();
  }
  if (Number.isFinite(expected) && bytes !== expected) throw new Error(`the new agent came with ${bytes} of ${expected} bytes`);
  if (bytes === 0) throw new Error('the new agent came empty');
  return bytes;
}

/**
 * Baixa, confere e troca o executável. Devolve o que o novo disse no `--version`. Lança com a frase
 * quando um passo dá errado — e aí o atual está onde estava.
 */
export async function selfUpdate(options: UpdateOptions): Promise<string> {
  if (!canSelfUpdate(options.platform, options.execPath)) throw new Error('this agent does not update itself here (it runs by hand, or is not the compiled agent)');
  const paths = updatePaths(options.execPath);
  await rm(paths.incoming, { force: true });
  try {
    await download(options, paths.incoming);
    if (options.platform !== 'win32') await chmod(paths.incoming, 0o755);
    const said = await (options.versionOf ?? runVersion)(paths.incoming);
    if (!said.startsWith('rende-agent ')) throw new Error(`the new agent said "${said}" to --version`);
    await rm(paths.old, { force: true });
    await rename(paths.current, paths.old);
    try {
      await rename(paths.incoming, paths.current);
    } catch (error) {
      await rename(paths.old, paths.current);
      throw error;
    }
    return said;
  } catch (error) {
    await rm(paths.incoming, { force: true });
    throw error;
  }
}

/** Apaga o executável de antes da última troca, se ainda estiver lá. Nunca lança. */
export async function removeOldExecutable(execPath: string): Promise<boolean> {
  const { old } = updatePaths(execPath);
  try {
    await stat(old);
  } catch {
    return false;
  }
  await rm(old, { force: true }).catch(() => undefined);
  return true;
}
