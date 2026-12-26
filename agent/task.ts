/**
 * UMA TAREFA, do começo ao fim — o probe (ler a cena com o `c4dpy`) ou o render (o `Commandline`).
 *
 *   1. O sinal de vida começa na hora em que a tarefa chega (a cópia da cena também conta tempo) e
 *      vai a cada `heartbeatSeconds`, com os frames feitos. Falhou a rede: o render continua, e a
 *      próxima tentativa vem mais cedo, com espera crescente.
 *   2. A cena vai para o cache (`scene.ts`): baixada do R2 pelo link do `claim`, ou copiada (`file:`,
 *      dev). O C4D roda dali.
 *   3. O sinal de vida respondeu `stop: true` (cancelada, ou não é mais desta máquina): o C4D morre
 *      na hora, a árvore inteira, e a tarefa é largada SEM avisar mais nada.
 *   4. O agente vai parar (Ctrl-C, SIGTERM): o C4D morre e a tarefa volta para a fila pelo `release`
 *      (como LOST, sem contar falha).
 *   5. Deu certo e o servidor tem o bucket (`uploadOutputs`): as saídas sobem para o R2
 *      (`transfer.ts`, `frames/job-<número>/…`) ANTES do `complete`, que leva as chaves. Upload que
 *      esgota as tentativas: a tarefa falha com o erro.
 *   6. No fim, `complete` ou `fail`, tentando de novo enquanto o servidor não responde. Se ele voltar
 *      dizendo que a tarefa não é mais desta máquina (409), o resultado é jogado fora.
 *
 * CEDER (marco 5): o sinal de vida respondeu `yield: true` — um job urgente espera e não há máquina
 * livre. O render segue até o frame atual aparecer na pasta (e assentar: o C4D começa o frame
 * seguinte, ou os arquivos dele param de mudar), e só então o C4D morre. Os frames prontos (os
 * primeiros da tarefa: o C4D renderiza em ordem) sobem para o R2 e vão no `yield`; o que sobrou de
 * frames seguintes é apagado. Se o pedido chega antes de o C4D abrir, a tarefa cede sem renderizar
 * nada; se o frame atual é o último, ela termina e segue o `complete` normal.
 *
 * OS FRAMES AO VIVO (0.7.0, `live-frames.ts`): com um servidor que aceita (`hello.liveFrames`) e o
 * bucket ligado, cada frame que termina (o C4D começou o seguinte, ou os arquivos dele pararam) sobe
 * na hora, em segundo plano, e é registrado em `tasks/:id/frames` — o painel mostra o frame sem
 * esperar o bloco. No fim, a fila termina ANTES de os AOVs irem para `AOV/`, e o `complete` (ou o
 * `yield`) leva tudo, subindo só o que faltou ou mudou. Numa falha, os registrados ficam no servidor
 * (a tarefa é cortada neles) e o resto volta para a fila.
 *
 * FALHA CEDO: a linha fatal no log (`log-lines.ts`) mata o C4D e vira o erro; e sem sinal de vida por
 * tempo demais (`ProgressWatch`: frame novo, frame que começa ou o percentual que muda; o primeiro frame
 * do bloco tem pelo menos 2 h, os outros o maior entre `noProgressMinutes` e 3× o frame mais lento do
 * bloco), o render morre e a tarefa falha. SUCESSO = o `Commandline` saiu com 0 E todo
 * frame da tarefa tem a imagem principal; faltou frame, a frase diz quais.
 *
 * AS PISTAS (0.8.0, `lanes.ts`): cada pista roda as tarefas dela com este mesmo código, ao mesmo
 * tempo que as outras, com as GPUs dela (`-redshift-gpu`). Duas pistas podem pegar dois blocos do
 * MESMO job: a pasta do job e a cena no cache são as mesmas, e cada passo daqui (o progresso, o fim
 * de cada frame, os frames ao vivo, o AOV recolhido, a lista do `complete`, a limpeza do ceder) olha
 * só os frames DESTA tarefa. O que não tem frame no nome só vai quando ninguém mais usou as pastas
 * ao mesmo tempo (`sharedFolders`).
 *
 * O DISCO (0.12.0, `disk.ts`): a cena que não cabe no disco (nem depois de apagar o cache sem uso)
 * volta para a fila sem contar falha (`release` com `no-space`), e o job entra na lista de pulos
 * deste agente (`noRoom`) — outra máquina pega. A tarefa segura a cena e a pasta de frames do job
 * enquanto roda; no fim, com as saídas no R2 (`uploadOutputs`), a pasta de frames do job sai do disco
 * (se nenhuma outra pista a usa), e a arrumação de sempre (`tidy`) passa.
 *
 * OS TEMPOS (0.8.0, `timings.ts`): o log inteiro de cada tentativa fica em
 * `<workDir>/logs/job-N/task-I-attempt-K.log`; os tempos de cada frame lidos dele (o C4D antes do
 * Redshift, o Redshift, o C4D depois) vão para o fim desse log, para o log do agente (o resumo) e
 * para o `complete` (`timings`). Com `redshiftLog: Debug`, o Redshift diz também quanto levou para
 * extrair a cena e gravar o Cryptomatte.
 */

import { appendFile, copyFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

import {
  LOG_TAIL_BYTES,
  ProbeResult,
  type ClaimedTask,
  type CompleteRequestInput,
  type FailRequestInput,
  type OutputFileReport,
  type TaskFrames,
  type TaskTimings,
  type YieldRequestInput,
} from '../src/lib/agent/protocol';

import { AgentHttpError, isNotHeld, isRetryable, type AgentApi, type ClaimWants } from './api';
import blenderProbeScript from '../blender/probe.py' with { type: 'text' };
import type { FarmRecipes } from './farm-recipes';
import { backoffDelay, retry, sleep } from './backoff';
import { describeLaunch, hasC4d, probeLaunch, renderLaunch, type C4dInstall, type LaunchSpec } from './c4d';
import type { AgentConfig } from './config';
import { sharedFolders, type FolderUse } from './lanes';
import { classifyLine, licenseProblem } from './log-lines';
import { LICENSE_PAUSE_MS, type LicenseGate } from './license';
import { LiveFrames } from './live-frames';
import { describe, type Logger } from './logger';
import {
  collectAovs,
  fileFrame,
  formatFrameRanges,
  framesWithImage,
  outputBase,
  removeStaleOutputs,
  rootFileNames,
  snapshotImages,
  taskFiles,
  taskFrameList,
  walkFiles,
} from './outputs';
import { startProcess, type ProcessResult, type RunningProcess } from './process';
import { prepareScene, SceneError, type PreparedScene } from './scene';
import { describeTimings, FrameTimer, timingLines } from './timings';
import { holdDir, NoSpaceError, removeDir, tidy, type FreeBytes, type NoRoomJobs } from './disk';
import { downloadToFile, isServerVerdict, TransferError, uploadOutputs } from './transfer';
import { ensureUpscayl, UpscaylError, type UpscaylEngine, vulkanEnv } from './upscayl';
import type { Recipe } from '../src/lib/recipes/schema';

import { buildCommand, buildEnv, errorLine, recipeOfTask, REDSHIFT_RECIPE, rulesFor, wrapShell, type LogRules } from './recipe';
import type { RedshiftVersion } from './redshift-version';
import { AGENT_NAME, AGENT_VERSION } from './version';

/** O tempo máximo do probe (a especificação). */
export const PROBE_TIMEOUT_MS = 10 * 60 * 1000;

/** O primeiro frame do bloco carrega a cena e prepara o Redshift: ganha pelo menos esse tempo (minutos). */
export const FIRST_FRAME_MINUTES = 120;

/** Os frames seguintes ganham pelo menos tantas vezes o frame mais lento já feito no bloco. */
export const SLOW_FRAME_FACTOR = 3;

/**
 * O C4D QUE NÃO FECHA (0.17.4): o tempo que ele tem para sair depois de escrever "Rendering
 * successful" com todos os frames na pasta. Em 26/10/2026, nas VMs da Massed, 6 `Commandline` (jobs
 * #191, #192, #194 e #196) gravaram o frame e ficaram parados ao fechar (o processo dormindo num
 * futex, sem "C4D END") por até 35 min, cada um segurando uma placa até o vigia de 45 min. Passou do
 * tempo, o agente mata e a tarefa conta como pronta: o frame já está gravado.
 */
export const EXIT_GRACE_MS = 60_000;

/**
 * Quanto tempo sem frame novo antes de o C4D ser dado como travado (ms). O job #16 (15/10/2026): os
 * frames levavam ~22 min por placa, e o frame 0 passou de 45 — o limite fixo de 45 min matou o bloco
 * 0-9 (no #7, a mesma cena, também). Agora o limite acompanha a cena: o primeiro frame do bloco tem
 * pelo menos `FIRST_FRAME_MINUTES`; os outros, o maior entre `noProgressMinutes` e
 * `SLOW_FRAME_FACTOR` × o frame mais lento já feito. Um C4D travado de verdade ainda morre, só mais tarde.
 */
export function noProgressLimitMs(noProgressMinutes: number, framesDone: number, slowestFrameMs: number): number {
  const floor = noProgressMinutes * 60_000;
  if (framesDone === 0) return Math.max(floor, FIRST_FRAME_MINUTES * 60_000);
  return Math.max(floor, SLOW_FRAME_FACTOR * slowestFrameMs);
}

/**
 * O vigia do C4D parado (0.16.1). Sinal de vida: um frame novo gravado, um frame que começa ("Rendering
 * frame N") ou o percentual do frame que muda ("Progress: N%"). Só o C4D que passa `limitMs()` sem
 * nenhum deles é dado como travado. Até a 0.16.0 só o frame gravado contava: no job #25 (16/10/2026),
 * os frames levavam ~2 h por placa, e os frames 71, 101, 141 e 151, que passavam de 2 h, morreram 3
 * vezes cada um no meio do render (~24 h de placa jogadas fora). O percentual andando prova que não
 * travou. Os tempos chegam de fora (`now`), para o teste não esperar horas.
 */
export class ProgressWatch {
  private framesDone = 0;
  private slowestFrameMs = 0;
  private lastFrameAt: number;
  private lastLifeAt: number;
  private percent: number | null = null;

  constructor(
    private readonly noProgressMinutes: number,
    now: number,
  ) {
    this.lastFrameAt = now;
    this.lastLifeAt = now;
  }

  /** "Rendering frame N": o C4D passou para o frame seguinte. */
  frameStarted(now: number): void {
    this.lastLifeAt = now;
    this.percent = null;
  }

  /** "Progress: N%": só a mudança conta (o mesmo número repetido não prova nada). */
  progress(percent: number, now: number): void {
    if (percent === this.percent) return;
    this.percent = percent;
    this.lastLifeAt = now;
  }

  /** Quantos frames têm imagem agora. `true` quando chegou frame novo. */
  frames(done: number, now: number): boolean {
    if (done <= this.framesDone) return false;
    this.slowestFrameMs = Math.max(this.slowestFrameMs, (now - this.lastFrameAt) / (done - this.framesDone));
    this.framesDone = done;
    this.lastFrameAt = now;
    this.lastLifeAt = now;
    return true;
  }

  /** Quanto tempo sem sinal de vida derruba o C4D (as regras de `noProgressLimitMs`). */
  limitMs(): number {
    return noProgressLimitMs(this.noProgressMinutes, this.framesDone, this.slowestFrameMs);
  }

  /** Travado: nenhum sinal de vida por mais que o limite. */
  stalled(now: number): boolean {
    return now - this.lastLifeAt > this.limitMs();
  }
}

/** De quanto em quanto tempo os arquivos de saída são contados. */
const PROGRESS_EVERY_MS = 2000;

/** Cedendo (marco 5): os arquivos são olhados mais de perto, para o C4D morrer logo depois do frame. */
const YIELD_EVERY_MS = 500;

/**
 * Cedendo, sem a linha do frame seguinte no log (o stdout do C4D chega em blocos na torre): os
 * arquivos do último frame pronto têm que ficar parados por este tempo antes de o C4D morrer — a
 * imagem principal pode sair antes do multipass.
 */
export const YIELD_SETTLE_MS = 5000;

export interface TaskContext {
  readonly api: AgentApi;
  readonly config: AgentConfig;
  readonly install: C4dInstall;
  /** A arquitetura do processo do agente (`arm64`, `x64`): decide o `arch -arm64` no Mac. */
  readonly arch: string;
  readonly logger: Logger;
  /** O `probe.py` escrito na pasta de trabalho, caminho absoluto. */
  readonly probeScript: string;
  readonly heartbeatSeconds: number;
  /** Dispara quando o agente vai parar. */
  readonly shutdown: AbortSignal;
  /** O servidor aceita `tasks/:id/frames` (`hello.liveFrames`, 0.7.0): cada frame sobe assim que termina. */
  readonly liveFrames?: boolean;
  /** A pista de render desta tarefa (0.8.0, de 0). Padrão: 0. */
  readonly lane?: number;
  /** As GPUs da pista: um `-redshift-gpu` para cada. Vazio (o padrão): nenhum. */
  readonly gpus?: readonly number[];
  /** O começo de cada linha do log com mais de uma pista (`lane 1: `). Padrão: nada. */
  readonly laneTag?: string;
  /** Os jobs cuja cena não coube aqui (0.12.0): o `claim` pede para pular. Um por agente. */
  readonly noRoom?: NoRoomJobs;
  /** A pasta de preferências do C4D (os crashes velhos saem quando falta espaço); `null`: não mexe. */
  readonly prefsRoot?: string | null;
  /** O espaço livre no disco (o padrão: `statfs`; os testes trocam). */
  readonly free?: FreeBytes;
  /** O tempo para o C4D fechar depois de acabar (o padrão: `EXIT_GRACE_MS`; os testes trocam). */
  readonly exitGraceMs?: number;
  /** O servidor conhece as receitas (21/12/2026, `hello.recipes`): o `claim` diz as receitas que o agente pega. */
  readonly recipes?: boolean;
  /** O servidor tem os testes de receita (21/12/2026, `hello.recipeTests`): a pista 0 pergunta por eles. */
  readonly recipeTests?: boolean;
  /** As receitas do banco que esta máquina roda (etapa 5, `hello.recipeSync`): o Blender, e o que vier. */
  readonly farm?: FarmRecipes | null;
  /** A versão do Redshift que o agente conhece (13/11/2026): vai no `claim`, e o console de cada render a acerta. */
  readonly redshift?: RedshiftVersion;
  /** A máquina sem licença da Maxon (15/12/2026): a tarefa volta sem falha e o agente para de pedir por um tempo. */
  readonly license?: LicenseGate;
}

/**
 * Como a tarefa terminou, para o laço. `yielded`: cedeu a máquina para um job urgente (marco 5).
 * `no-room`: a cena não coube no disco e a tarefa voltou para a fila (0.12.0).
 */
export type TaskEnd = 'completed' | 'failed' | 'yielded' | 'stopped' | 'released' | 'dropped' | 'unauthorized' | 'unreported' | 'no-room';

type Outcome =
  | { readonly kind: 'complete'; readonly body: CompleteRequestInput; readonly logTail: string | null }
  | { readonly kind: 'fail'; readonly body: FailRequestInput }
  | { readonly kind: 'yield'; readonly body: YieldRequestInput }
  | { readonly kind: 'stopped' }
  /** A cena não coube no disco desta máquina (0.12.0): volta para a fila sem contar falha. */
  | { readonly kind: 'no-room'; readonly error: NoSpaceError }
  /** O render falhou pela máquina (o `node_error` da receita): volta para a fila sem contar falha. */
  | { readonly kind: 'node-error'; readonly detail: string }
  /** A máquina está sem a licença da Maxon (15/12/2026): volta para a fila sem contar falha. */
  | { readonly kind: 'no-license'; readonly detail: string }
  /** O servidor disse, no meio do upload, que a tarefa não é mais desta máquina (409) ou recusou o token (401). */
  | { readonly kind: 'verdict'; readonly end: 'dropped' | 'unauthorized' };

export function taskLabel(task: ClaimedTask): string {
  if (task.frames === null) return `job #${task.job.number} scene`;
  const { start, end, step } = task.frames;
  const range = start === end ? String(start) : `${start}-${end}${step === 1 ? '' : `x${step}`}`;
  return task.kind === 'UPSCALE' ? `job #${task.job.number} upscale ${range}` : `job #${task.job.number} frames ${range}`;
}

/** O rótulo no log: com mais de uma pista, a pista na frente (`lane 1: job #12 frames 11-20`). */
export function labelOf(task: ClaimedTask, ctx: Pick<TaskContext, 'laneTag'>): string {
  return `${ctx.laneTag ?? ''}${taskLabel(task)}`;
}

/** O erro do `fail` cabe em 4000 caracteres (o protocolo). */
function clip(text: string, max = 4000): string {
  const clean = text.trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function failure(error: string, framesDone: number, c4d?: RunningProcess | null): Outcome {
  const tail = c4d?.tail(LOG_TAIL_BYTES) ?? '';
  return { kind: 'fail', body: { error: clip(error), logTail: tail === '' ? null : tail, framesDone } };
}

/** O estado de uma tarefa rodando: o C4D da vez, os frames feitos e por que ela parou. */
class TaskRun {
  framesDone = 0;
  /** O percentual do frame que roda (a última linha "Progress: N%"; 0 quando um frame começa). */
  framePercent: number | null = null;
  stopReason: 'server' | 'shutdown' | 'unauthorized' | null = null;
  /** O servidor pediu para ceder (marco 5): a tarefa para no fim do frame atual. */
  yieldRequested = false;
  /** Dispara quando a tarefa para: o download da cena e o upload das saídas param junto. */
  readonly halted = new AbortController();
  private current: RunningProcess | null = null;
  private readonly onShutdown = (): void => this.stop('shutdown');

  constructor(private readonly ctx: TaskContext) {
    if (ctx.shutdown.aborted) this.stopReason = 'shutdown';
    else ctx.shutdown.addEventListener('abort', this.onShutdown, { once: true });
  }

  get stopped(): boolean {
    return this.stopReason !== null;
  }

  stop(reason: 'server' | 'shutdown' | 'unauthorized'): void {
    if (this.stopReason === null) this.stopReason = reason;
    this.halted.abort(reason);
    void this.current?.kill(reason === 'server' ? 'the server said stop' : reason === 'shutdown' ? 'the agent is stopping' : 'the token was refused');
  }

  /** Lança o C4D desta tarefa (e o mata na hora, se a tarefa já parou). */
  start(spec: LaunchSpec, logFile: string, onLine?: (line: string) => void): RunningProcess {
    const header = [`[${AGENT_NAME} ${AGENT_VERSION}] ${new Date().toISOString()}`, `[${AGENT_NAME}] cwd: ${spec.cwd}`, `[${AGENT_NAME}] ${describeLaunch(spec)}`, ''];
    this.current = startProcess(spec, { logFile, header, ...(onLine === undefined ? {} : { onLine }) });
    if (this.stopped) void this.current.kill('the task was stopped before Cinema 4D started');
    return this.current;
  }

  dispose(): void {
    this.ctx.shutdown.removeEventListener('abort', this.onShutdown);
  }
}

/** O arquivo de log desta tentativa: `<workDir>/logs/job-12/task-3-attempt-1.log`. */
export function taskLogFile(workDir: string, task: ClaimedTask): string {
  return join(workDir, 'logs', `job-${task.job.number}`, `task-${task.index}-attempt-${task.attempt}.log`);
}

// ─────────────────────────────── O sinal de vida ───────────────────────────────

async function heartbeatLoop(task: ClaimedTask, ctx: TaskContext, run: TaskRun, until: AbortSignal): Promise<void> {
  const label = labelOf(task, ctx);
  const everyMs = ctx.heartbeatSeconds * 1000;
  let failures = 0;
  while (!until.aborted) {
    await sleep(failures === 0 ? everyMs : Math.min(everyMs, backoffDelay(failures, { baseMs: 2000 })), until);
    if (until.aborted) return;
    try {
      const reply = await ctx.api.heartbeat(task.id, run.framesDone, run.framePercent);
      if (failures > 0) ctx.logger.info(`${label}: the server answers again`);
      failures = 0;
      if (reply.stop) {
        if (until.aborted) return; // A tarefa já foi entregue: o "pare" é sobre ela, e não há o que parar.
        ctx.logger.info(`${label}: the server said stop (${reply.reason}); stopping Cinema 4D and dropping the task`);
        run.stop('server');
        return;
      }
      if (reply.yield && !run.yieldRequested && task.kind === 'RENDER' && !until.aborted) {
        run.yieldRequested = true;
        ctx.logger.info(`${label}: an urgent job needs this machine; stopping at the end of the current frame`);
      }
    } catch (error) {
      if (error instanceof AgentHttpError && error.status === 401) {
        ctx.logger.error(`${label}: the server refused the machine token (${error.message}); stopping Cinema 4D`);
        run.stop('unauthorized');
        return;
      }
      failures += 1;
      if (failures === 1 || failures % 10 === 0) ctx.logger.warn(`${label}: heartbeat failed (${describe(error)}); the render goes on`);
    }
  }
}

// ─────────────────────────────── O probe ───────────────────────────────

interface ProbeSummary {
  readonly text: string;
}

function summarizeProbe(probe: ProbeResult): ProbeSummary {
  const parts: string[] = [];
  const render = probe.render !== undefined && !('erro' in probe.render) ? probe.render : null;
  if (render?.largura !== undefined && render.altura !== undefined) parts.push(`${render.largura} × ${render.altura}`);
  const frames = render?.frames !== undefined && 'inicio' in render.frames ? render.frames : null;
  if (frames !== null) parts.push(`frames ${frames.inicio}-${frames.fim}${frames.passo === 1 ? '' : `x${frames.passo}`}`);
  const assets = probe.assets !== undefined && !('erro' in probe.assets) ? probe.assets : null;
  if (assets?.faltando !== undefined && assets.faltando > 0) parts.push(`${assets.faltando} missing texture${assets.faltando === 1 ? '' : 's'}`);
  return { text: parts.join(', ') };
}

/** O JSON do probe: o arquivo `--out`, ou a linha `RENDE_PROBE {…}` do stdout. */
async function readProbe(outFile: string, stdoutLine: string | null): Promise<Record<string, unknown> | null> {
  const parse = (text: string): Record<string, unknown> | null => {
    try {
      const value: unknown = JSON.parse(text);
      return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };
  try {
    const fromFile = parse(await readFile(outFile, 'utf8'));
    if (fromFile !== null) return fromFile;
  } catch {
    // Sem o arquivo: vale a linha do stdout.
  }
  return stdoutLine === null ? null : parse(stdoutLine);
}

async function runProbe(task: ClaimedTask, ctx: TaskContext, run: TaskRun, scene: PreparedScene): Promise<Outcome> {
  const label = labelOf(task, ctx);
  const dir = join(ctx.config.workDir, 'probe', `job-${task.job.number}`);
  await mkdir(dir, { recursive: true });
  const out = join(dir, 'probe.json');
  const thumb = join(dir, 'preview.jpg');
  await rm(out, { force: true });
  await rm(thumb, { force: true });

  // A linha `RENDE_PROBE {…}` do stdout, guardada pelo leitor de linhas (num objeto: a variável
  // muda dentro do callback, e o TypeScript não enxerga isso numa `let`).
  const seen: { probeLine: string | null } = { probeLine: null };
  const spec = probeLaunch(ctx.install, { script: ctx.probeScript, scene: scene.file, out, thumb }, ctx.arch);
  ctx.logger.info(`${label}: reading the scene with c4dpy`);
  const c4d = run.start(spec, taskLogFile(ctx.config.workDir, task), (line) => {
    if (line.startsWith('RENDE_PROBE ')) seen.probeLine = line.slice('RENDE_PROBE '.length);
  });
  const timer = setTimeout(() => void c4d.kill('timeout'), PROBE_TIMEOUT_MS);
  const result = await c4d.done;
  clearTimeout(timer);
  if (run.stopped) return { kind: 'stopped' };

  if (result.spawnError !== null) return failure(`Could not start c4dpy (${ctx.install.c4dpy}): ${result.spawnError}`, 0, c4d);
  if (result.killedBecause === 'timeout') {
    return failure('c4dpy took more than 10 minutes to read the scene and was stopped. Is the Maxon App open and signed in on this machine?', 0, c4d);
  }
  const json = await readProbe(out, seen.probeLine);
  if (json === null) {
    const last = c4d.lastLine();
    return failure(`c4dpy did not return the scene data (exit code ${result.exitCode ?? result.signal ?? '?'})${last === null ? '.' : `. Last line: ${last}`}`, 0, c4d);
  }
  if (json['ok'] !== true) return failure(`Couldn't read the scene: ${typeof json['erro'] === 'string' ? json['erro'] : 'c4dpy gave no reason'}`, 0, c4d);
  const parsed = ProbeResult.safeParse(json);
  if (!parsed.success) return failure(`The scene data from c4dpy is not what the server expects: ${parsed.error.issues[0]?.message ?? 'invalid'}`, 0, c4d);

  const summary = summarizeProbe(parsed.data);
  ctx.logger.info(`${label}: read the scene in ${result.seconds} s${summary.text === '' ? '' : `: ${summary.text}`}`);
  return { kind: 'complete', body: { framesDone: 0, renderSeconds: result.seconds, files: [], probe: parsed.data }, logTail: c4d.tail(LOG_TAIL_BYTES) };
}

/**
 * O probe do Blender (etapa 5, 21/12/2026): o `blender/probe.py`, embutido no agente, roda dentro do Blender que
 * a receita achou na máquina (`-b <cena> --python probe.py -- --out probe.json`). O JSON tem o formato do probe
 * do C4D: as cenas do `.blend` são os takes.
 */
async function runBlenderProbe(task: ClaimedTask, ctx: TaskContext, run: TaskRun, scene: PreparedScene): Promise<Outcome> {
  const label = labelOf(task, ctx);
  const blender = ctx.farm?.list().find((entry) => entry.recipe.adapter === 'blender') ?? null;
  // Sem o Blender (desinstalado depois do `claim`): a culpa é da máquina.
  if (blender === null) return { kind: 'node-error', detail: 'This machine has no Blender to read the scene.' };
  const dir = join(ctx.config.workDir, 'probe', `job-${task.job.number}`);
  await mkdir(dir, { recursive: true });
  const out = join(dir, 'probe.json');
  await rm(out, { force: true });
  const script = join(ctx.config.workDir, 'blender', 'probe.py');
  await mkdir(join(ctx.config.workDir, 'blender'), { recursive: true });
  await writeFile(script, blenderProbeScript);
  const seen: { probeLine: string | null } = { probeLine: null };
  const spec: LaunchSpec = { ...wrapShell(blender.exe, ['-b', scene.file, '--python', script, '--', '--out', out]), cwd: dir, env: {} };
  ctx.logger.info(`${label}: reading the scene with Blender${blender.version === null ? '' : ` ${blender.version}`}`);
  const proc = run.start(spec, taskLogFile(ctx.config.workDir, task), (line) => {
    if (line.startsWith('RENDE_PROBE ')) seen.probeLine = line.slice('RENDE_PROBE '.length);
  });
  const timer = setTimeout(() => void proc.kill('timeout'), PROBE_TIMEOUT_MS);
  const result = await proc.done;
  clearTimeout(timer);
  if (run.stopped) return { kind: 'stopped' };
  if (result.spawnError !== null) return failure(`Could not start Blender (${blender.exe}): ${result.spawnError}`, 0, proc);
  if (result.killedBecause === 'timeout') return failure('Blender took more than 10 minutes to read the scene and was stopped.', 0, proc);
  const json = await readProbe(out, seen.probeLine);
  if (json === null) {
    const last = proc.lastLine();
    return failure(`Blender did not return the scene data (exit code ${result.exitCode ?? result.signal ?? '?'})${last === null ? '.' : `. Last line: ${last}`}`, 0, proc);
  }
  if (json['ok'] !== true) return failure(`Couldn't read the scene: ${typeof json['erro'] === 'string' ? json['erro'] : 'Blender gave no reason'}`, 0, proc);
  const parsed = ProbeResult.safeParse(json);
  if (!parsed.success) return failure(`The scene data from Blender is not what the server expects: ${parsed.error.issues[0]?.message ?? 'invalid'}`, 0, proc);
  const summary = summarizeProbe(parsed.data);
  ctx.logger.info(`${label}: read the scene in ${result.seconds} s${summary.text === '' ? '' : `: ${summary.text}`}`);
  return { kind: 'complete', body: { framesDone: 0, renderSeconds: result.seconds, files: [], probe: parsed.data }, logTail: proc.tail(LOG_TAIL_BYTES) };
}

// ─────────────────────────────── O render ───────────────────────────────

/**
 * O render, com as pastas marcadas (`sharedFolders`, 0.8.0): outra pista que use a pasta do job ou a
 * da cena ao mesmo tempo marca as duas tarefas, e o que não tem frame no nome fica de fora.
 */
async function runRender(task: ClaimedTask, ctx: TaskContext, run: TaskRun, scene: PreparedScene, recipe: Recipe): Promise<Outcome> {
  // Os outros adaptadores (etapa 5): o comando da receita, com o programa que o agente achou na máquina.
  if (recipe.adapter !== 'c4d') return runCommandRender(task, ctx, run, scene, recipe);
  const jobDir = join(ctx.config.workDir, 'out', `job-${task.job.number}`);
  const folders = sharedFolders.enter([jobDir, scene.dir]);
  try {
    const engine = (frames: TaskFrames, base: string): RenderEngine => ({
      spec: renderLaunch(
        ctx.install,
        { scene: scene.file, start: frames.start, end: frames.end, step: frames.step, take: task.job.take, outDir: jobDir, base, gpus: ctx.gpus ?? [], redshiftLog: ctx.config.redshiftLog },
        ctx.arch,
        recipe,
      ),
      program: ctx.install.commandline,
      name: 'Commandline',
      app: 'Cinema 4D',
      recipeErrors: false,
      recipeTimes: false,
      rules: rulesFor(recipe),
    });
    return await renderIn(task, ctx, run, scene.dir, jobDir, folders, engine);
  } finally {
    folders.leave();
  }
}

/**
 * O render de uma receita de comando (etapa 5, 21/12/2026): o Blender (`adapter: blender`) e qualquer programa
 * de linha de comando (`adapter: command`). O comando sai do `render.command` com as lacunas da tarefa, roda na
 * pasta do job, e o resto é o laço de sempre (`renderIn`): o frame ao vivo, o vigia, os arquivos.
 */
async function runCommandRender(task: ClaimedTask, ctx: TaskContext, run: TaskRun, scene: PreparedScene, recipe: Recipe): Promise<Outcome> {
  const entry = ctx.farm?.get(recipe.id) ?? null;
  // A receita sumiu da máquina (o programa foi desinstalado): a culpa é da máquina, a tarefa volta sem contar falha.
  if (entry === null) return { kind: 'node-error', detail: `${recipe.name} is not on this machine anymore.` };
  const jobDir = join(ctx.config.workDir, 'out', `job-${task.job.number}`);
  const workDir = join(ctx.config.workDir, 'work', task.id);
  await mkdir(workDir, { recursive: true });
  const folders = sharedFolders.enter([jobDir, scene.dir]);
  try {
    const engine = (frames: TaskFrames, base: string): RenderEngine => ({
      spec: commandRenderLaunch(recipe, entry.exe, { scene: scene.file, frames, take: task.job.take, outDir: jobDir, base, workDir, gpus: ctx.gpus ?? [], install: ctx.install }),
      program: entry.exe,
      name: basename(entry.exe),
      app: recipe.name,
      recipeErrors: true,
      recipeTimes: true,
      rules: rulesFor(recipe),
    });
    return await renderIn(task, ctx, run, scene.dir, jobDir, folders, engine);
  } finally {
    folders.leave();
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** O comando de render de uma receita de comando, com as lacunas da tarefa. */
export function commandRenderLaunch(
  recipe: Recipe,
  exe: string,
  target: { readonly scene: string; readonly frames: TaskFrames; readonly take: string | null; readonly outDir: string; readonly base: string; readonly workDir: string; readonly gpus: readonly number[]; readonly install: Pick<C4dInstall, 'dir' | 'c4dpy'> },
): LaunchSpec {
  const values = {
    exe,
    scene: target.scene,
    frame: String(target.frames.start),
    start: String(target.frames.start),
    end: String(target.frames.end),
    step: String(target.frames.step),
    take: target.take ?? '',
    out_dir: target.outDir,
    out_base: target.base,
    work_dir: target.workDir,
    gpu: target.gpus.length === 0 ? '' : String(target.gpus[0]),
    gpus: target.gpus.join(','),
    c4d_dir: target.install.dir,
    c4dpy: target.install.c4dpy,
  };
  const [program, ...args] = buildCommand(recipe.render.command ?? [], values);
  // Os argumentos de cada placa da pista (`render.gpu_args`), no fim, como no `c4d`.
  const gpuArgs = recipe.render.gpu_args === undefined ? [] : target.gpus.flatMap((gpu) => buildCommand(recipe.render.gpu_args ?? [], { ...values, gpu: String(gpu) }));
  return { ...wrapShell(program ?? exe, [...args, ...gpuArgs]), cwd: target.outDir, env: buildEnv(recipe.render.env, values) };
}

/**
 * Quem renderiza os frames: o `Commandline` (o Redshift) ou o programa da receita (etapa 5).
 * `name` é o programa nas frases ("Commandline exited with…"); `app`, o motor ("Cinema 4D says…").
 */
interface RenderEngine {
  readonly spec: LaunchSpec;
  readonly program: string;
  readonly name: string;
  readonly app: string;
  /**
   * As linhas de erro da receita (`node_error` e `error`) param o programa na hora: as receitas de comando
   * (etapa 5). O `Commandline` segue pelo caminho do Redshift.
   */
  readonly recipeErrors: boolean;
  /** Os tempos de cada frame pelas linhas `frame_started` e `frame_done` da receita (etapa 5; o Blender). */
  readonly recipeTimes: boolean;
  /** As regras do log da receita do motor (21/12/2026): o começo do frame, o percentual, o fim, os erros. */
  readonly rules: LogRules;
}

async function renderIn(
  task: ClaimedTask,
  ctx: TaskContext,
  run: TaskRun,
  sceneDir: string,
  jobDir: string,
  folders: FolderUse,
  engineFor: (frames: TaskFrames, base: string) => RenderEngine,
): Promise<Outcome> {
  const label = labelOf(task, ctx);
  const taskFramesSpec = task.frames;
  if (taskFramesSpec === null) return failure('A render task came without frames.', 0);
  const frames = taskFrameList(taskFramesSpec);
  const frameSet = new Set(frames);
  const base = outputBase(task.job.scene.file, task.job.takeInName ? task.job.take : null);
  await mkdir(join(jobDir, 'AOV'), { recursive: true });
  const stale = await removeStaleOutputs(jobDir, base, frameSet);
  if (stale > 0) ctx.logger.info(`${label}: removed ${stale} file${stale === 1 ? '' : 's'} left by an earlier attempt`);
  const sceneSnapshot = await snapshotImages(sceneDir);
  // Pediram para ceder antes de o C4D abrir: não há frame começado, e a tarefa volta inteira.
  if (run.yieldRequested) {
    ctx.logger.info(`${label}: making room for an urgent job before Cinema 4D started; no frame rendered`);
    return { kind: 'yield', body: { framesDone: 0, renderSeconds: 0, files: [] } };
  }

  const engine = engineFor(taskFramesSpec, base);
  const spec = engine.spec;
  const logFile = taskLogFile(ctx.config.workDir, task);
  // O que as linhas do log contam (num objeto: muda dentro do callback).
  // `lastStarted`: o último "Rendering frame N" do log — o C4D só começa um frame depois de gravar o anterior.
  // `succeededAt`: quando chegou o "Rendering successful" (o C4D que não fecha, 0.17.4).
  // `nodeError`: uma linha do `node_error` da receita — a máquina, e não a cena.
  const seen: { fatal: string | null; nodeError: string | null; warnings: string[]; redshiftSeconds: number; lastStarted: number | null; succeededAt: number | null; c4d: RunningProcess | null } = {
    fatal: null,
    nodeError: null,
    warnings: [],
    redshiftSeconds: 0,
    lastStarted: null,
    succeededAt: null,
    c4d: null,
  };
  const startedAt = Date.now();
  // Os tempos de cada frame, pela hora de chegada das linhas do log (0.8.0).
  // Uma receita de comando (o Blender, etapa 5) mede o frame pelas linhas dela; o C4D, pelas do C4D.
  const timer = new FrameTimer(startedAt, ctx.config.redshiftLog, engine.recipeTimes ? { frameStarted: engine.rules.frameStarted, frameDone: engine.rules.frameDone } : null);
  // Os frames ao vivo (0.7.0): só com o bucket e um servidor que tem a rota.
  const live =
    task.uploadOutputs && ctx.liveFrames === true
      ? new LiveFrames({
          api: ctx.api,
          taskId: task.id,
          label,
          logger: ctx.logger,
          files: { jobDir, base, sceneDir, sceneSnapshot },
          frames,
          signal: run.halted.signal,
          settleMs: YIELD_SETTLE_MS,
          timing: (frame) => timer.frameTiming(frame),
        })
      : null;
  // A linha "Rendering frame N" acorda o vigia na hora: o frame anterior acabou de ser gravado.
  const nudge: { wake: (() => void) | null } = { wake: null };
  // O vigia do C4D parado: frame novo, frame que começa ou percentual que muda (0.16.1).
  const watch = new ProgressWatch(ctx.config.noProgressMinutes, Date.now());
  ctx.logger.info(`${label}: rendering ${frames.length} frame${frames.length === 1 ? '' : 's'} with ${engine.name} (attempt ${task.attempt})${live === null ? '' : '; each frame goes to the farm as soon as it is written'}`);
  const c4d = run.start(spec, logFile, (line) => {
    timer.line(line);
    const redshift = ctx.redshift?.see(line) ?? null;
    if (redshift !== null) ctx.logger.info(`${label}: this machine renders with Redshift ${redshift}`);
    const started = engine.rules.frameStarted?.exec(line.trim()) ?? null;
    // Só o frame NOVO conta como começo (etapa 5): o Blender repete o `Fra:N` em toda linha do frame.
    if (started !== null && Number(started[1]) !== seen.lastStarted) {
      seen.lastStarted = Number(started[1]);
      run.framePercent = 0;
      watch.frameStarted(Date.now());
      if (live !== null) nudge.wake?.();
    }
    const errorSeen = engine.recipeErrors ? errorLine(line, engine.rules) : null;
    if (errorSeen !== null && seen.fatal === null && seen.nodeError === null) {
      if (errorSeen.kind === 'node-error') seen.nodeError = errorSeen.message;
      else seen.fatal = errorSeen.message;
      ctx.logger.warn(`${label}: ${errorSeen.message}; stopping ${engine.app}`);
      void seen.c4d?.kill('fatal');
      return;
    }
    const kind = classifyLine(line, engine.rules);
    if (kind.kind === 'progress' && kind.percent !== undefined) {
      run.framePercent = kind.percent;
      watch.progress(kind.percent, Date.now());
    }
    if (kind.kind === 'fatal' && seen.fatal === null) {
      seen.fatal = line.trim();
      ctx.logger.warn(`${label}: ${engine.app} says "${seen.fatal}"; stopping it`);
      void seen.c4d?.kill('fatal');
    } else if (kind.kind === 'warning') {
      if (seen.warnings.length < 20 && !seen.warnings.includes(line.trim())) seen.warnings.push(line.trim());
    } else if (kind.kind === 'redshift-time') {
      seen.redshiftSeconds += kind.seconds ?? 0;
    } else if (kind.kind === 'success' && seen.succeededAt === null) {
      seen.succeededAt = Date.now();
    }
  });
  seen.c4d = c4d;
  // A linha fatal que chegou antes de `seen.c4d` existir (no primeiro bloco do stdout).
  if (seen.fatal !== null || seen.nodeError !== null) void c4d.kill('fatal');

  // O progresso pelos arquivos, a cada 2 s; sem sinal de vida por tempo demais (`ProgressWatch`), o
  // render morre. Cedendo (marco 5), a cada 0,5 s: o C4D morre logo que o frame atual estiver gravado.
  const watching = new AbortController();
  let stoppedAfterMinutes = 0;
  const exitGraceMs = ctx.exitGraceMs ?? EXIT_GRACE_MS;
  const yielding = new YieldWatch(frames, ctx, label);
  const watcher = (async () => {
    while (!watching.signal.aborted) {
      await wakeableSleep(run.yieldRequested ? YIELD_EVERY_MS : PROGRESS_EVERY_MS, watching.signal, nudge);
      if (watching.signal.aborted) return;
      const withImage = framesWithImage(await rootFileNames(jobDir), base, frameSet);
      const done = withImage.size;
      if (watch.frames(done, Date.now())) {
        run.framesDone = done;
        ctx.logger.info(`${label}: ${done}/${frames.length} frames`);
      } else if (watch.stalled(Date.now())) {
        stoppedAfterMinutes = Math.round(watch.limitMs() / 60_000);
        ctx.logger.warn(`${label}: no progress in ${stoppedAfterMinutes} min (no new frame, and the frame percent did not move); stopping ${engine.app}`);
        void c4d.kill('no-progress');
        return;
      }
      if (live !== null) await live.poll(withImage, seen.lastStarted);
      if (done === frames.length && seen.succeededAt !== null && Date.now() - seen.succeededAt > exitGraceMs) {
        ctx.logger.warn(`${label}: ${engine.app} finished every frame but did not close in ${Math.round(exitGraceMs / 1000)} s; stopping it (the frames are kept)`);
        void c4d.kill('stuck-exit');
        return;
      }
      if (run.yieldRequested && (await yielding.ready(withImage, seen.lastStarted, jobDir, base))) {
        void c4d.kill('yield');
        return;
      }
    }
  })();

  let result: ProcessResult;
  try {
    result = await c4d.done;
  } finally {
    watching.abort();
    await watcher;
  }
  if (run.stopped) {
    await live?.close();
    return { kind: 'stopped' };
  }
  const timings = await noteTimings(label, ctx, logFile, timer);
  // A fila dos frames ao vivo termina ANTES de os AOVs mudarem de pasta (ela lê de onde estão).
  if (live !== null) await live.finish(framesWithImage(await rootFileNames(jobDir), base, frameSet), seen.lastStarted);

  try {
    const moved = await collectAovs({ jobDir, base, frames: frameSet, sceneDir, sceneSnapshot, shared: folders.shared });
    if (moved.length > 0) ctx.logger.info(`${label}: moved ${moved.length} AOV file${moved.length === 1 ? '' : 's'} with their own path into AOV/`);
  } catch (error) {
    ctx.logger.warn(`${label}: could not collect the AOV files (${describe(error)})`);
  }
  const withImage = framesWithImage(await rootFileNames(jobDir), base, frameSet);
  run.framesDone = withImage.size;
  const missing = frames.filter((frame) => !withImage.has(frame));
  const context = seen.warnings.length === 0 ? '' : ` (${seen.warnings.slice(0, 3).join('; ')})`;

  if (result.killedBecause === 'yield' && yielding.kept !== null) {
    // Nunca menos que os frames já registrados ao vivo: eles estão no servidor.
    const kept = Math.max(Math.min(yielding.kept, leadingFrames(frames, withImage)), live?.saved ?? 0);
    return yieldOutcome(task, ctx, run, { jobDir, base, frames, kept, seconds: result.seconds, startedAt }, live);
  }

  if (result.spawnError !== null) return failure(`Could not start ${engine.name} (${engine.program}): ${result.spawnError}`, run.framesDone, c4d);
  // A máquina falhou (o `node_error` da receita): a tarefa volta sem contar falha; os frames prontos ao vivo ficam.
  if (seen.nodeError !== null) return { kind: 'node-error', detail: seen.nodeError };
  if (result.killedBecause === 'no-progress') return failure(`No progress in ${stoppedAfterMinutes} minutes (no new frame, and the frame percent did not move): the render was stopped.`, run.framesDone, c4d);
  if (seen.fatal !== null) return failure(`${seen.fatal}${context}`, run.framesDone, c4d);
  // O C4D que acabou e não fechou (0.17.4) morreu pelo agente: a saída dele não diz nada.
  if (result.exitCode !== 0 && result.killedBecause !== 'stuck-exit') {
    const last = c4d.lastLine();
    return failure(`${engine.name} exited with ${result.exitCode === null ? `signal ${result.signal ?? '?'}` : `code ${result.exitCode}`}${last === null ? '' : `. Last line: ${last}`}${context}`, run.framesDone, c4d);
  }
  if (missing.length > 0) {
    return failure(`${engine.name} finished, but ${missing.length === 1 ? 'frame' : 'frames'} ${formatFrameRanges(missing)} ${missing.length === 1 ? 'has' : 'have'} no image (${base}####.<ext>)${context}`, run.framesDone, c4d);
  }

  // Com outra pista na mesma pasta ao mesmo tempo, o arquivo sem frame no nome não tem dono certo.
  const listed = await taskFiles(jobDir, base, frameSet, startedAt);
  const rendered = folders.shared ? listed.filter((file) => file.frame !== null) : listed;
  if (rendered.length < listed.length) {
    ctx.logger.warn(`${label}: left out ${listed.length - rendered.length} file${listed.length - rendered.length === 1 ? '' : 's'} without a frame number: another lane used the same folder at the same time`);
  }
  const perFrame = Math.round((result.seconds / frames.length) * 10) / 10;
  ctx.logger.info(
    `${label}: rendered ${frames.length} frame${frames.length === 1 ? '' : 's'} in ${result.seconds} s (${perFrame} s per frame${engine.recipeErrors ? '' : `, Redshift ${Math.round(seen.redshiftSeconds * 10) / 10} s`}), ${rendered.length} files` +
      (seen.warnings.length === 0 ? '' : `, ${seen.warnings.length} warning${seen.warnings.length === 1 ? '' : 's'}`),
  );
  const timed = timings === null ? {} : { timings };
  if (!task.uploadOutputs || rendered.length === 0) {
    return { kind: 'complete', body: { framesDone: frames.length, renderSeconds: result.seconds, files: rendered, ...timed }, logTail: c4d.tail(LOG_TAIL_BYTES) };
  }
  const uploaded = await deliverOutputs(task, ctx, run, jobDir, rendered, live);
  if (!Array.isArray(uploaded)) return uploaded;
  return { kind: 'complete', body: { framesDone: frames.length, renderSeconds: result.seconds, files: uploaded, ...timed }, logTail: c4d.tail(LOG_TAIL_BYTES) };
}

/**
 * Os tempos de cada frame (0.8.0): o resumo vai para o log do agente, e uma linha por frame para o
 * fim do log da tarefa. Devolve os tempos (para o `complete`), ou `null` sem frame terminado.
 */
async function noteTimings(label: string, ctx: TaskContext, logFile: string, timer: FrameTimer): Promise<TaskTimings | null> {
  const timings = timer.timings();
  const summary = describeTimings(timings);
  if (summary === null) return null;
  ctx.logger.info(`${label}: ${summary}`);
  const lines = ['', `[${AGENT_NAME}] ${summary}`, ...timingLines(timings).map((line) => `[${AGENT_NAME}] ${line}`), ''];
  await appendFile(logFile, lines.join('\n')).catch(() => undefined);
  return timings;
}

/**
 * Espera `ms`, ou menos: a tarefa parou (`signal`), ou o log disse que um frame começou (`nudge.wake`,
 * os frames ao vivo).
 */
async function wakeableSleep(ms: number, signal: AbortSignal, nudge: { wake: (() => void) | null }): Promise<void> {
  const tick = new AbortController();
  const stop = (): void => tick.abort();
  nudge.wake = stop;
  signal.addEventListener('abort', stop, { once: true });
  try {
    await sleep(ms, tick.signal);
  } finally {
    signal.removeEventListener('abort', stop);
    nudge.wake = null;
  }
}

/** Quantos frames do começo da tarefa já têm a imagem principal (o C4D renderiza em ordem). */
export function leadingFrames(frames: readonly number[], withImage: ReadonlySet<number>): number {
  let count = 0;
  while (count < frames.length && withImage.has(frames[count] as number)) count += 1;
  return count;
}

/**
 * QUANDO O C4D PODE MORRER, cedendo (marco 5). No pedido, o frame atual é o seguinte aos que já
 * estão prontos: espera ele aparecer na pasta. Aí espera ele ASSENTAR — o log mostra o C4D
 * começando um frame depois dele (o C4D grava o frame antes de começar o seguinte), ou os arquivos
 * dele (a imagem principal e os AOVs) ficam parados por `YIELD_SETTLE_MS`. Se o frame atual é o
 * último da tarefa, não mata: o C4D termina sozinho e a tarefa segue o `complete`.
 */
class YieldWatch {
  /** Os frames que ficam (os primeiros da tarefa), decididos quando o C4D vai morrer. */
  kept: number | null = null;
  private target: number | null = null;
  private settle: { readonly frame: number; signature: string; since: number } | null = null;

  constructor(
    private readonly frames: readonly number[],
    private readonly ctx: TaskContext,
    private readonly label: string,
  ) {}

  async ready(withImage: ReadonlySet<number>, lastStarted: number | null, jobDir: string, base: string): Promise<boolean> {
    const lead = leadingFrames(this.frames, withImage);
    if (this.target === null) {
      this.target = lead + 1;
      if (this.target >= this.frames.length) this.ctx.logger.info(`${this.label}: the current frame is the last one; finishing the task instead`);
      else this.ctx.logger.info(`${this.label}: waiting for frame ${this.frames[lead] ?? '?'} to be written`);
    }
    // O frame atual é o último (ou já foram todos): o C4D sai sozinho.
    if (this.target >= this.frames.length || lead >= this.frames.length) return false;
    if (lead < this.target) return false;
    const frame = this.frames[lead - 1] as number;
    if (lastStarted !== null && lastStarted > frame) return this.decide(lead, 'the next frame started');
    const signature = (await walkFiles(jobDir))
      .filter((file) => fileFrame(file.name, base) === frame)
      .map((file) => `${file.name}:${file.bytes}`)
      .sort()
      .join('|');
    if (this.settle === null || this.settle.frame !== frame || this.settle.signature !== signature) {
      this.settle = { frame, signature, since: Date.now() };
      return false;
    }
    return Date.now() - this.settle.since >= YIELD_SETTLE_MS ? this.decide(lead, 'its files stopped changing') : false;
  }

  private decide(kept: number, why: string): boolean {
    this.kept = kept;
    this.ctx.logger.info(`${this.label}: frame ${this.frames[kept - 1] ?? '?'} is written (${why}); stopping Cinema 4D to make room`);
    return true;
  }
}

interface YieldInput {
  readonly jobDir: string;
  readonly base: string;
  readonly frames: readonly number[];
  /** Os frames que ficam: os `kept` primeiros. */
  readonly kept: number;
  readonly seconds: number;
  readonly startedAt: number;
}

/**
 * O C4D morreu para ceder: apaga o que sobrou dos frames seguintes (o frame que começou e não
 * terminou), sobe os arquivos dos frames prontos e monta o `yield`.
 */
async function yieldOutcome(task: ClaimedTask, ctx: TaskContext, run: TaskRun, input: YieldInput, live: LiveFrames | null): Promise<Outcome> {
  const label = labelOf(task, ctx);
  const keptFrames = new Set(input.frames.slice(0, input.kept));
  const dropped = await removeStaleOutputs(input.jobDir, input.base, new Set(input.frames.slice(input.kept)));
  run.framesDone = input.kept;
  // Só os arquivos de frame: um arquivo sem frame, de uma tarefa cortada no meio, não é confiável.
  const files = (await taskFiles(input.jobDir, input.base, keptFrames, input.startedAt)).filter((file) => file.frame !== null && keptFrames.has(file.frame));
  ctx.logger.info(
    `${label}: made room after ${input.kept} frame${input.kept === 1 ? '' : 's'} in ${input.seconds} s, ${files.length} files` +
      (dropped === 0 ? '' : `; removed ${dropped} file${dropped === 1 ? '' : 's'} of the frame that was cut`),
  );
  if (!task.uploadOutputs || files.length === 0) return { kind: 'yield', body: { framesDone: input.kept, renderSeconds: input.seconds, files } };
  const uploaded = await deliverOutputs(task, ctx, run, input.jobDir, files, live);
  if (Array.isArray(uploaded)) return { kind: 'yield', body: { framesDone: input.kept, renderSeconds: input.seconds, files: uploaded } };
  // Os frames prontos não subiram: a tarefa volta para a fila (como LOST), sem contar uma falha — a
  // cena não teve culpa, e quem cedeu foi a máquina. Os já registrados ao vivo ficam (o servidor corta).
  if (uploaded.kind === 'fail') {
    ctx.logger.warn(`${label}: ${uploaded.body.error}; giving the whole task back instead`);
    return { kind: 'stopped' };
  }
  return uploaded;
}

/**
 * As saídas do fim da tarefa (o `complete` ou o `yield`): o que já subiu ao vivo e não mudou vai com a
 * chave de lá; o resto sobe agora (`sendOutputs`). Devolve a lista com as chaves, ou o desfecho.
 */
async function deliverOutputs(task: ClaimedTask, ctx: TaskContext, run: TaskRun, jobDir: string, files: OutputFileReport[], live: LiveFrames | null): Promise<OutputFileReport[] | Outcome> {
  const { ready, todo } = live === null ? { ready: [], todo: files } : await live.split(jobDir, files);
  if (ready.length > 0) ctx.logger.info(`${labelOf(task, ctx)}: ${ready.length} file${ready.length === 1 ? ' was' : 's were'} already uploaded as the frames finished`);
  const uploaded = todo.length === 0 ? [] : await sendOutputs(task, ctx, run, jobDir, todo);
  if (!Array.isArray(uploaded)) return uploaded;
  return [...ready, ...uploaded].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Sobe as saídas para o R2 (`frames/job-<número>/…`). Devolve a lista com as chaves, ou o desfecho.
 *
 * O SERVIDOR QUE NÃO RESPONDE (0.8.1, a queda de 13/10/2026) não falha a tarefa: os links das saídas
 * vêm dele (`upload-urls`), e sem ele o upload espera e tenta de novo (5 s a 30 s) até ele voltar — os
 * frames estão prontos no disco. Antes, uma queda de ~1 min no fim da tarefa a fazia falhar, e os
 * frames não registrados eram renderizados de novo. O que o servidor disser na volta vale: 409 (a
 * tarefa não é mais desta máquina) larga tudo, como sempre. O erro do próprio R2 continua falhando a
 * tarefa depois das tentativas de `transfer.ts`.
 */
async function sendOutputs(task: ClaimedTask, ctx: TaskContext, run: TaskRun, jobDir: string, files: OutputFileReport[]): Promise<OutputFileReport[] | Outcome> {
  const label = labelOf(task, ctx);
  const bytes = files.reduce((sum, file) => sum + file.bytes, 0);
  const started = Date.now();
  ctx.logger.info(`${label}: uploading ${files.length} file${files.length === 1 ? '' : 's'} (${Math.round(bytes / 1024)} KB) to the farm storage`);
  try {
    const uploaded = await retry(
      () =>
        uploadOutputs({
          api: ctx.api,
          taskId: task.id,
          jobDir,
          files,
          signal: run.halted.signal,
          onRetry: (name, error) => ctx.logger.warn(`${label}: upload of ${name} failed (${describe(error)}); trying again`),
        }),
      {
        // Só o servidor que não responde (a rede, o 5xx): o erro do R2 (`TransferError`) não é `isRetryable`.
        isRetryable,
        signal: run.halted.signal,
        backoff: { baseMs: 5000, maxMs: 30_000 },
        onRetry: (error, _attempt, delay) => ctx.logger.warn(`${label}: the server did not give the upload links (${describe(error)}); the frames wait on disk, trying again in ${Math.round(delay / 1000)} s`),
      },
    );
    ctx.logger.info(`${label}: uploaded ${uploaded.length} files in ${Math.round((Date.now() - started) / 100) / 10} s`);
    return uploaded;
  } catch (error) {
    if (run.stopped) return { kind: 'stopped' };
    if (isServerVerdict(error)) return { kind: 'verdict', end: error.status === 401 ? 'unauthorized' : 'dropped' };
    if (error instanceof TransferError || error instanceof AgentHttpError) return failure(error.message, run.framesDone);
    return failure(`Could not upload the outputs: ${describe(error)}`, run.framesDone);
  }
}

// ─────────────────────────────── O upscale (marco 10) ───────────────────────────────

/** Os tamanhos de bloco do upscayl-bin, em ordem: o automático e, se faltar memória ou o Vulkan falhar, menores. */
export const UPSCALE_TILES: readonly number[] = [0, 256, 128];

/** O nome da saída do upscayl-bin: o da entrada, em PNG (`shot0001.jpg` → `shot0001.png`). */
export function upscaledOutputName(name: string): string {
  const leaf = name.replace(/\\/gu, '/').split('/').pop() ?? name;
  return `${leaf.replace(/\.[^.]+$/u, '')}.png`;
}

/** Os argumentos do upscayl-bin (os mesmos do plugin da farm antiga): uma pasta de entrada, uma de saída. */
export function upscaylArgs(input: { readonly inDir: string; readonly outDir: string; readonly scale: number; readonly tile: number; readonly engine: UpscaylEngine; readonly model: string; readonly gpus: readonly number[] }): string[] {
  const gpus = input.gpus.length === 0 ? [] : ['-g', input.gpus.join(',')];
  const threads = input.gpus.length <= 1 ? '1:2:2' : `1:${input.gpus.map(() => '2').join(',')}:2`;
  const tile = input.gpus.length <= 1 ? String(input.tile) : input.gpus.map(() => String(input.tile)).join(',');
  return ['-i', input.inDir, '-o', input.outDir, '-s', String(input.scale), '-t', tile, '-m', input.engine.modelsDir, '-n', input.model, '-j', threads, '-f', 'png', ...gpus];
}

async function fileSize(path: string): Promise<number> {
  return stat(path).then(
    (info) => (info.isFile() ? info.size : 0),
    () => 0,
  );
}

/**
 * Uma tarefa de upscale (marco 10): o motor (baixado na primeira vez, `upscayl.ts`), as imagens numa
 * pasta (do R2 no job de render; do zip da cena no avulso), o upscayl-bin nas placas da pista — com
 * bloco automático e, se falhar, 256 e depois 128 —, e as saídas no R2 (`upscaled/` no job de render,
 * a raiz no avulso). O progresso: as imagens prontas contam como frames, e o percentual da imagem
 * da vez vai no sinal de vida. Pedido de ceder (marco 5) não se aplica: o bloco termina.
 */
async function runUpscale(task: ClaimedTask, ctx: TaskContext, run: TaskRun, scene: PreparedScene | null): Promise<Outcome> {
  const label = labelOf(task, ctx);
  const up = task.upscale;
  if (up === null) return failure('The server sent an upscale task without its images.', 0);
  if (up.inputs.length === 0) return failure('This upscale task has no images.', 0);
  let engine: UpscaylEngine;
  try {
    engine = await ensureUpscayl({ workDir: ctx.config.workDir, platform: ctx.install.platform, model: up.model, signal: run.halted.signal, log: (line) => ctx.logger.info(`${label}: ${line}`) });
  } catch (error) {
    if (run.stopped) return { kind: 'stopped' };
    return failure(error instanceof UpscaylError ? error.message : `Could not prepare the upscaler: ${describe(error)}`, 0);
  }
  const base = join(ctx.config.workDir, 'upscale', `task-${task.id}`);
  const inDir = join(base, 'in');
  const outDir = join(base, 'out');
  const sendDir = join(base, 'send');
  await rm(base, { recursive: true, force: true });
  await mkdir(inDir, { recursive: true });
  try {
    // As imagens, numa pasta só desta tarefa (o upscayl-bin lê a pasta inteira).
    const staged: { readonly frame: number; readonly name: string; readonly out: string }[] = [];
    const outs = new Set<string>();
    for (const input of up.inputs) {
      const leaf = input.name.replace(/\\/gu, '/').split('/').pop() ?? input.name;
      const out = upscaledOutputName(input.name);
      if (outs.has(out.toLowerCase())) return failure(`Two images of this task would become ${out}: ${input.name} and another one.`, 0);
      outs.add(out.toLowerCase());
      const target = join(inDir, leaf);
      if (up.fromScene) {
        if (scene === null) return failure('The images zip of this job did not come.', 0);
        await copyFile(join(scene.dir, ...input.name.replace(/\\/gu, '/').split('/')), target).catch(() => {
          throw new SceneError(`There is no ${input.name} in the images zip.`);
        });
      } else if (input.url !== null) {
        try {
          await downloadToFile(input.url, target, { expectedBytes: null, signal: run.halted.signal });
        } catch (error) {
          if (run.stopped) return { kind: 'stopped' };
          return failure(`Could not download ${input.name} for the upscale: ${describe(error)}`, 0);
        }
      } else {
        // Sem bucket (dev): a imagem que o render deixou na pasta do job, nesta máquina.
        const local = join(ctx.config.workDir, 'out', `job-${task.job.number}`, ...input.name.split('/'));
        if ((await fileSize(local)) === 0) return failure(`The server sent ${input.name} without a download link, and it is not on this machine.`, 0);
        await copyFile(local, target);
      }
      staged.push({ frame: input.frame, name: input.name, out });
    }
    ctx.logger.info(`${label}: upscaling ${staged.length} image${staged.length === 1 ? '' : 's'} ${up.scale}× with ${up.model}${(ctx.gpus ?? []).length === 0 ? '' : ` on GPU ${(ctx.gpus ?? []).join(',')}`}`);

    const env = await vulkanEnv(ctx.install.platform);
    const logFile = taskLogFile(ctx.config.workDir, task);
    let lastError = '';
    let seconds = 0;
    let finished: RunningProcess | null = null;
    for (const tile of UPSCALE_TILES) {
      await rm(outDir, { recursive: true, force: true });
      await mkdir(outDir, { recursive: true });
      run.framesDone = 0;
      run.framePercent = 0;
      const spec: LaunchSpec = { command: engine.binary, args: upscaylArgs({ inDir, outDir, scale: up.scale, tile, engine, model: up.model, gpus: ctx.gpus ?? [] }), cwd: base, env };
      let done = 0;
      const proc = run.start(spec, logFile, (line) => {
        const text = line.trim();
        if (/Upscayled Successfully/iu.test(text)) {
          done += 1;
          run.framesDone = Math.min(done, staged.length);
          run.framePercent = 0;
          return;
        }
        const percent = /^(\d+(?:\.\d+)?)%?$/u.exec(text);
        if (percent !== null) run.framePercent = Math.min(100, Math.round(Number(percent[1])));
      });
      const result: ProcessResult = await proc.done;
      seconds += result.seconds;
      if (run.stopped) return { kind: 'stopped' };
      if (result.spawnError !== null) return failure(`Could not start the upscaler (${engine.binary}): ${result.spawnError}`, 0, proc);
      const missing: string[] = [];
      for (const item of staged) if ((await fileSize(join(outDir, item.out))) === 0) missing.push(item.out);
      if (result.exitCode === 0 && missing.length === 0) {
        finished = proc;
        break;
      }
      const last = proc.lastLine();
      lastError =
        result.exitCode !== 0
          ? `upscayl-bin exited with ${result.exitCode === null ? `signal ${result.signal ?? '?'}` : `code ${result.exitCode}`}${last === null ? '' : `. Last line: ${last}`}`
          : `upscayl-bin finished, but ${missing.length} image${missing.length === 1 ? '' : 's'} did not come out (${missing.slice(0, 3).join(', ')}${missing.length > 3 ? '…' : ''})`;
      if (tile !== UPSCALE_TILES[UPSCALE_TILES.length - 1]) ctx.logger.warn(`${label}: ${lastError}; trying again with a smaller tile`);
      finished = null;
      if (tile === UPSCALE_TILES[UPSCALE_TILES.length - 1]) return failure(`${lastError} (tried tiles ${UPSCALE_TILES.map((size) => (size === 0 ? 'auto' : size)).join(', ')}).`, 0, proc);
    }
    if (finished === null) return failure(lastError === '' ? 'The upscaler did not run.' : lastError, 0);
    run.framesDone = staged.length;
    ctx.logger.info(`${label}: upscaled ${staged.length} image${staged.length === 1 ? '' : 's'} in ${Math.round(seconds * 10) / 10} s`);

    // As saídas com o nome que o servidor espera: `upscaled/shot0001.png` no job de render, a raiz no avulso.
    const files: OutputFileReport[] = [];
    for (const item of staged) {
      const name = `${up.outputPrefix}${item.out}`;
      const target = join(sendDir, ...name.split('/'));
      await mkdir(join(target, '..'), { recursive: true });
      await rename(join(outDir, item.out), target);
      files.push({ name, bytes: await fileSize(target), frame: item.frame, key: null });
    }
    if (!task.uploadOutputs) {
      // Sem bucket (dev): as saídas ficam na pasta do job desta máquina, como as do render.
      const jobDir = join(ctx.config.workDir, 'out', `job-${task.job.number}`);
      for (const file of files) {
        const target = join(jobDir, ...file.name.split('/'));
        await mkdir(join(target, '..'), { recursive: true });
        await copyFile(join(sendDir, ...file.name.split('/')), target);
      }
      return { kind: 'complete', body: { framesDone: staged.length, renderSeconds: seconds, files }, logTail: finished.tail(LOG_TAIL_BYTES) };
    }
    const uploaded = await sendOutputs(task, ctx, run, sendDir, files);
    if (!Array.isArray(uploaded)) return uploaded;
    return { kind: 'complete', body: { framesDone: staged.length, renderSeconds: seconds, files: uploaded }, logTail: finished.tail(LOG_TAIL_BYTES) };
  } finally {
    await rm(base, { recursive: true, force: true }).catch(() => undefined);
  }
}

// ─────────────────────────────── O fim ───────────────────────────────

async function report(task: ClaimedTask, ctx: TaskContext, outcome: Extract<Outcome, { kind: 'complete' | 'fail' | 'yield' }>): Promise<TaskEnd> {
  const label = labelOf(task, ctx);
  try {
    if (outcome.kind === 'yield') {
      const reply = await retry(() => ctx.api.yieldTask(task.id, outcome.body), {
        isRetryable,
        signal: ctx.shutdown,
        onRetry: (error, _attempt, delay) => ctx.logger.warn(`${label}: could not report the yield (${describe(error)}); trying again in ${Math.round(delay / 1000)} s`),
      });
      ctx.logger.info(`${label}: made room for an urgent job: ${reply.kept} frame${reply.kept === 1 ? '' : 's'} kept, ${reply.requeued} back in the queue`);
      return 'yielded';
    }
    if (outcome.kind === 'complete') {
      await retry(() => ctx.api.complete(task.id, outcome.body), {
        isRetryable,
        signal: ctx.shutdown,
        onRetry: (error, _attempt, delay) => ctx.logger.warn(`${label}: could not report the result (${describe(error)}); trying again in ${Math.round(delay / 1000)} s`),
      });
      ctx.logger.info(`${label}: done`);
      return 'completed';
    }
    const reply = await retry(() => ctx.api.fail(task.id, outcome.body), {
      isRetryable,
      signal: ctx.shutdown,
      onRetry: (error, _attempt, delay) => ctx.logger.warn(`${label}: could not report the failure (${describe(error)}); trying again in ${Math.round(delay / 1000)} s`),
    });
    ctx.logger.warn(`${label}: failed: ${outcome.body.error}${reply.final ? ' (third failure: the task is FAILED)' : ''}`);
    return 'failed';
  } catch (error) {
    if (isNotHeld(error)) {
      ctx.logger.info(`${label}: the task is not ours anymore (${(error as AgentHttpError).reason ?? '409'}); the result was dropped`);
      return 'dropped';
    }
    if (error instanceof AgentHttpError && error.status === 401) {
      ctx.logger.error(`${label}: the server refused the machine token (${error.message})`);
      return 'unauthorized';
    }
    // O servidor recusou o `yield` (um arquivo que não é dos frames feitos): a tarefa volta inteira.
    if (outcome.kind === 'yield' && error instanceof AgentHttpError && error.status === 422) {
      ctx.logger.warn(`${label}: the server refused the yield (${error.message}); giving the whole task back`);
      return release(task, ctx);
    }
    // O servidor recusou o resultado (o take do job não está na cena, a faixa ilegível): é falha.
    if (outcome.kind === 'complete' && error instanceof AgentHttpError && error.status === 422) {
      return report(task, ctx, { kind: 'fail', body: { error: clip(error.message), logTail: outcome.logTail, framesDone: 0 } });
    }
    ctx.logger.error(`${label}: could not report (${describe(error)}); the task goes back to the queue when its lease ends`);
    return 'unreported';
  }
}

async function release(task: ClaimedTask, ctx: TaskContext, why?: { readonly reason: 'no-space' | 'node-error' | 'no-license'; readonly detail: string }): Promise<TaskEnd> {
  const label = labelOf(task, ctx);
  try {
    const body = why === undefined ? {} : { reason: why.reason, detail: why.detail };
    await retry(() => ctx.api.release(task.id, body), { isRetryable, maxAttempts: 3, backoff: { baseMs: 500, maxMs: 2000 } });
    ctx.logger.info(`${label}: gave the task back to the queue`);
    return why === undefined ? 'released' : why.reason === 'no-space' ? 'no-room' : 'released';
  } catch (error) {
    if (isNotHeld(error)) return 'dropped';
    ctx.logger.warn(`${label}: could not give the task back (${describe(error)}); it returns to the queue when its lease ends`);
    return 'unreported';
  }
}

/** Roda a tarefa inteira e diz como ela terminou. Nunca lança. */
export async function runTask(task: ClaimedTask, ctx: TaskContext): Promise<TaskEnd> {
  const label = labelOf(task, ctx);
  const run = new TaskRun(ctx);
  const beats = new AbortController();
  const heartbeats = heartbeatLoop(task, ctx, run, beats.signal);
  // A pasta de frames do job fica segura até o fim (0.12.0): abrir espaço não apaga o que a tarefa usa.
  const jobDir = task.kind === 'RENDER' ? join(ctx.config.workDir, 'out', `job-${task.job.number}`) : null;
  const releaseJobDir = jobDir === null ? null : holdDir(jobDir);
  let scene: PreparedScene | null = null;
  try {
    let outcome: Outcome;
    try {
      // O upscale de um job de render (marco 10) não precisa da cena: as imagens vêm do R2, uma a uma.
      // A receita do job (21/12/2026): a que o servidor mandou, ou a embutida.
      const recipe = recipeOfTask(task, (line) => ctx.logger.warn(`${label}: ${line}`));
      const needsScene = task.kind !== 'UPSCALE' || task.upscale?.fromScene === true;
      ctx.logger.info(`${label}: got it (attempt ${task.attempt})${needsScene ? '; preparing the scene' : ''}`);
      if (needsScene) {
        const fromBucket = task.job.scene.url !== null;
        scene = await prepareScene(task.job, {
          workDir: ctx.config.workDir,
          allowLocalScenes: ctx.config.allowLocalScenes,
          windows: ctx.install.platform === 'win32',
          signal: run.halted.signal,
          onDownload: (bytes, total) => ctx.logger.info(`${label}: downloading the scene: ${Math.round(bytes / 1024)} KB${total === null ? '' : ` of ${Math.round(total / 1024)} KB`}`),
          prefsRoot: ctx.prefsRoot ?? null,
          log: (line) => ctx.logger.info(`${label}: making room on the disk: ${line}`),
          ...(ctx.free === undefined ? {} : { free: ctx.free }),
        });
        ctx.logger.info(`${label}: scene ${scene.reused ? 'already in the cache' : `${fromBucket ? 'downloaded from the farm storage' : 'copied to the cache'} in ${Math.round(scene.seconds * 10) / 10} s`} (${scene.file})`);
      }
      outcome = run.stopped
        ? { kind: 'stopped' }
        : task.kind === 'UPSCALE'
          ? await runUpscale(task, ctx, run, scene)
          : scene === null
            ? failure('The agent has no scene for this task.', 0)
            : task.kind === 'PROBE'
              ? /\.blend$/iu.test(scene.file)
                ? await runBlenderProbe(task, ctx, run, scene)
                : await runProbe(task, ctx, run, scene)
              : await runRender(task, ctx, run, scene, recipe);
    } catch (error) {
      if (error instanceof NoSpaceError) outcome = { kind: 'no-room', error };
      else outcome = error instanceof SceneError ? failure(error.message, 0) : failure(`The agent failed: ${describe(error)}`, run.framesDone);
    }
    // O C4D sem licença (15/12/2026): a culpa é da máquina, e não da cena. Vale para o render e o probe.
    if (outcome.kind === 'fail') {
      const line = licenseProblem(outcome.body.error) ?? licenseProblem(outcome.body.logTail);
      if (line !== null) outcome = { kind: 'no-license', detail: line };
    }

    if (run.stopReason === 'server') return 'stopped';
    if (run.stopReason === 'unauthorized') return 'unauthorized';
    if (outcome.kind === 'verdict') {
      ctx.logger.info(`${label}: the server ${outcome.end === 'dropped' ? 'says the task is not ours anymore; the result was dropped' : 'refused the machine token'}`);
      return outcome.end;
    }
    // Parando o agente: o que já está pronto (o fim, ou os frames de quem cedeu) ainda é entregue.
    if (run.stopReason === 'shutdown' && outcome.kind !== 'complete' && outcome.kind !== 'yield') return await release(task, ctx);
    if (outcome.kind === 'stopped') return await release(task, ctx);
    if (outcome.kind === 'no-room') {
      ctx.logger.warn(`${label}: ${outcome.error.message} Giving the task back so another machine takes it.`);
      ctx.noRoom?.add(task.job.id);
      return await release(task, ctx, { reason: 'no-space', detail: outcome.error.detail });
    }
    if (outcome.kind === 'node-error') {
      ctx.logger.warn(`${label}: ${outcome.detail}. Giving the task back without a failure.`);
      return await release(task, ctx, { reason: 'node-error', detail: outcome.detail.slice(0, 200) });
    }
    if (outcome.kind === 'no-license') {
      ctx.logger.error(`${label}: Cinema 4D has no Maxon license on this machine (${outcome.detail}); giving the task back without a failure and asking the Maxon account for a free license`);
      const end = await release(task, ctx, { reason: 'no-license', detail: outcome.detail.slice(0, 200) });
      if (ctx.license !== undefined) {
        if (await ctx.license.recover()) ctx.logger.info('got a free Maxon license from the account; taking tasks again');
        else ctx.logger.error(`no free Maxon license in the account; no tasks here for ${Math.round(LICENSE_PAUSE_MS / 60_000)} min (free one, or use Transfer in the Maxon portal)`);
      }
      return end;
    }
    return await report(task, ctx, outcome);
  } finally {
    beats.abort();
    await heartbeats;
    run.dispose();
    scene?.release();
    releaseJobDir?.();
    await cleanUp(task, ctx, jobDir);
  }
}

/**
 * Depois da tarefa (0.12.0): com as saídas no R2, os frames do disco não servem mais (a mesma tarefa
 * de volta aqui apaga os dela antes de renderizar) — a pasta do job sai, se nenhuma outra pista a usa.
 * E a arrumação de sempre. Nunca lança.
 */
async function cleanUp(task: ClaimedTask, ctx: TaskContext, jobDir: string | null): Promise<void> {
  try {
    if (jobDir !== null && task.uploadOutputs) await removeDir(jobDir);
    await tidy({ workDir: ctx.config.workDir, prefsRoot: ctx.prefsRoot ?? null, log: (line) => ctx.logger.info(line), ...(ctx.free === undefined ? {} : { free: ctx.free }) });
  } catch (error) {
    ctx.logger.warn(`could not clean the work folder (${describe(error)})`);
  }
}

/** O que pedir no `claim` (21/12/2026), com um servidor que conhece receitas: o Redshift e as do banco. */
export function claimWants(ctx: Pick<TaskContext, 'recipes' | 'farm'> & { readonly install?: Pick<C4dInstall, 'missing'> }): ClaimWants | undefined {
  if (ctx.recipes !== true) return undefined;
  // As receitas do banco achadas na máquina (etapa 5) e as cenas que o probe lê; sem elas, o pedido de antes.
  // Sem o C4D (etapa 5): nem o Redshift, nem o probe do `.c4d`.
  const c4d = ctx.install === undefined || hasC4d(ctx.install);
  const farm = ctx.farm ?? null;
  const extra = farm !== null ? { probeScenes: farm.probeScenes() } : c4d ? {} : { probeScenes: [] };
  return { recipes: [...(c4d ? [REDSHIFT_RECIPE.id] : []), ...(farm?.ids() ?? [])], ...extra };
}
