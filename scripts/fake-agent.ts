/**
 * O AGENTE DE MENTIRA — faz o ciclo inteiro do agente contra o painel LOCAL, sem C4D: se apresenta,
 * pede tarefa, "renderiza" esperando um tempo por frame, manda sinal de vida e termina (ou falha).
 * É o que testa a fila de ponta a ponta sem C4D, e o que faz a CARGA do teste de 0.8.1 (a queda com
 * 4 pistas): várias pistas, frames ao vivo, vários arquivos por frame e a demora do upload.
 *
 *   RENDE_AGENT_TOKEN=rende_m_… npm run fake-agent -- --seconds-per-frame 0.2
 *   RENDE_AGENT_TOKEN=rende_m_… npm run fake-agent -- --lanes 4 --live-frames --files-per-frame 3 \
 *     --seconds-per-frame 1 --upload-ms 300 --duration 300 --stats-file /tmp/vm-01.json
 *
 * O TOKEN vem SÓ de `RENDE_AGENT_TOKEN`: na linha de comando ele ficaria no histórico do shell e no
 * `ps` de quem estiver na máquina. Ele nunca é impresso. O token sai do `npm run dev:machine`.
 *
 * Opções:
 *   --seconds-per-frame 0.2   quanto cada frame "leva" (padrão 1)
 *   --fail-rate 0.1           chance (0 a 1) de uma tarefa de render falhar (padrão 0)
 *   --fail-frames 21-30       a tarefa com algum destes frames falha sempre (a lista do Deadline)
 *   --fail-probe              o probe falha sempre ("a cena não abre")
 *   --probe-frames 1-50       os frames que o probe falso diz que a cena tem (padrão 1-100)
 *   --probe-seconds 1         quanto o probe "leva" (padrão 1)
 *   --heartbeat-seconds 15    o sinal de vida (padrão: o que o servidor manda no hello)
 *   --exit-when-idle 10       sai depois de N segundos sem tarefa (padrão: nunca)
 *   --no-yield                ignora o `yield: true` do sinal de vida (o agente de antes da 0.6.0)
 *   --no-probe-slot           não lê cenas ao lado do render (o agente de antes da 0.6.0)
 *   --url http://localhost:3005
 *
 * A CARGA (0.8.1):
 *   --lanes 4                 pistas de render (0.8.0): cada uma pede e roda as tarefas dela ao mesmo
 *                             tempo que as outras (padrão 1)
 *   --live-frames             cada frame que termina pede os links (`upload-urls`), "sobe" e é
 *                             registrado (`tasks/:id/frames`), numa fila por tarefa, em ordem — como o
 *                             agente de verdade (0.7.0). Sem isto, tudo vai no `complete`
 *   --files-per-frame 3       arquivos por frame: a imagem principal e os AOVs (padrão 1)
 *   --upload-ms 300           quanto o upload de cada frame "leva" (a demora do R2, padrão 0)
 *   --put                     sobe de verdade para o bucket local, pelos links assinados
 *   --file-bytes 65536        o tamanho de cada arquivo com `--put` (padrão 64 KB)
 *   --duration 300            para de pedir tarefa depois de N segundos e sai quando as que roda
 *                             terminarem
 *   --timeout-ms 30000        o tempo máximo de cada pedido (o agente de verdade: 30 s)
 *   --stats-file f.json       no fim, os tempos de cada rota (e os erros) em JSON
 *   --report-seconds 30       a cada N segundos, o resumo dos tempos no log (padrão: só no fim)
 *   --trace-file f.csv        uma linha por pedido (hora do fim, rota, ms, status): a linha do tempo
 *
 * A URGÊNCIA (marco 5), como o agente de verdade: o sinal de vida que responde `yield: true` faz o
 * agente terminar o frame atual e chamar `tasks/:id/yield` com os frames feitos (e os arquivos
 * deles); e, enquanto renderiza, ele pede probe do lado de probe (`claim` com `slot: 'probe'`) a
 * cada `pollSeconds` e "lê a cena" ao lado, com o próprio sinal de vida.
 *
 * Ctrl-C (ou SIGTERM) termina a tarefa em andamento e sai. Para simular uma máquina que caiu no
 * meio do render, mate o processo com `kill -9`: a tarefa volta para a fila quando o aluguel vencer.
 *
 * Só roda com o banco local (`src/lib/dev/local-database.ts`) e contra um endereço desta máquina.
 */
import 'dotenv/config';

import { appendFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';

import type { z } from 'zod';

import {
  AgentErrorBody,
  ClaimResponse,
  CompleteResponse,
  FailResponse,
  FrameResponse,
  HeartbeatResponse,
  HelloResponse,
  ReleaseResponse,
  UploadUrlsResponse,
  YieldResponse,
  type AgentOs,
  type ClaimedTask,
  type CompleteRequestInput,
  type FailRequestInput,
  type HelloRequestInput,
  type ProbeResult,
  type YieldRequestInput,
} from '../src/lib/agent/protocol';
import { assertLocalDevelopment, isLoopbackUrl } from '../src/lib/dev/local-database';
import { parseFrames } from '../src/lib/frames';

// ─────────────────────────────── travas e opções ───────────────────────────────

assertLocalDevelopment('fake-agent', process.env);

const argv = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const has = (name: string): boolean => argv.includes(`--${name}`);
const number = (name: string, fallback: number): number => {
  const raw = flag(name);
  const value = raw === undefined ? fallback : Number(raw);
  if (!Number.isFinite(value) || value < 0) throw new Error(`--${name} needs a number of at least 0; got "${raw}".`);
  return value;
};

if (has('token')) throw new Error('fake-agent reads the token from RENDE_AGENT_TOKEN only, never from the command line.');
const TOKEN = process.env['RENDE_AGENT_TOKEN']?.trim() ?? '';
if (TOKEN === '') throw new Error('Set RENDE_AGENT_TOKEN (npm run dev:machine prints one).');

const BASE = (flag('url') ?? 'http://localhost:3005').replace(/\/+$/u, '');
if (!isLoopbackUrl(BASE)) throw new Error(`fake-agent only talks to this machine (localhost); got ${BASE}.`);

const SECONDS_PER_FRAME = number('seconds-per-frame', 1);
const FAIL_RATE = Math.min(1, number('fail-rate', 0));
const FAIL_FRAMES = new Set(flag('fail-frames') === undefined ? [] : parseFrames(flag('fail-frames') ?? ''));
const FAIL_PROBE = has('fail-probe');
const PROBE_SECONDS = number('probe-seconds', 1);
const EXIT_WHEN_IDLE = flag('exit-when-idle') === undefined ? null : number('exit-when-idle', 0);
const YIELDS = !has('no-yield');
const PROBE_SLOT = !has('no-probe-slot');
const LANES = Math.max(1, Math.floor(number('lanes', 1)));
const LIVE_FRAMES = has('live-frames');
const FILES_PER_FRAME = Math.max(1, Math.floor(number('files-per-frame', 1)));
const UPLOAD_MS = number('upload-ms', 0);
const PUT = has('put');
const FILE_BYTES = Math.max(1, Math.floor(number('file-bytes', 64 * 1024)));
const DURATION = flag('duration') === undefined ? null : number('duration', 0);
const TIMEOUT_MS = number('timeout-ms', 30_000);
const STATS_FILE = flag('stats-file');
const REPORT_SECONDS = flag('report-seconds') === undefined ? null : number('report-seconds', 30);
const TRACE_FILE = flag('trace-file');

/** `1-50`, `1-99x2` ou `7` → a faixa do probe (`inicio`, `fim`, `passo`, as chaves do `probe.py`). */
function probeRange(text: string): { inicio: number; fim: number; passo: number } {
  const match = /^(-?\d+)(?:-(-?\d+)(?:x(\d+))?)?$/u.exec(text.trim());
  if (match === null) throw new Error(`--probe-frames takes one range, like 1-50 or 1-99x2; got "${text}".`);
  const inicio = Number(match[1]);
  return { inicio, fim: match[2] === undefined ? inicio : Number(match[2]), passo: match[3] === undefined ? 1 : Number(match[3]) };
}
const PROBE_RANGE = probeRange(flag('probe-frames') ?? '1-100');

const AGENT_OS: AgentOs = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux';

const STARTED = Date.now();
let name = 'fake-agent';
let stopping = false;
/** Quantas pistas estão renderizando agora (o lado de probe só pede enquanto alguma renderiza). */
let rendering = 0;
/** O lado de probe segue pedindo (fecha quando o agente sai). */
let laneOpen = true;

function log(message: string): void {
  console.log(`${new Date().toISOString().slice(11, 19)} [${name}] ${message}`);
}

/** Passou do `--duration`: não pede mais tarefa. */
function timeIsUp(): boolean {
  return DURATION !== null && Date.now() - STARTED >= DURATION * 1000;
}

// ─────────────────────────────── os tempos de cada rota ───────────────────────────────

/** Os tempos (ms) e os erros de cada rota, para o resumo e o `--stats-file`. */
const stats = new Map<string, { ms: number[]; errors: Map<string, number> }>();

function routeOf(path: string): string {
  return path.replace(/^\/api\/agent\//u, '').replace(/^tasks\/[^/]+\//u, 'tasks/:id/');
}

function note(path: string, ms: number, error: string | null): void {
  const route = routeOf(path);
  const entry = stats.get(route) ?? { ms: [], errors: new Map<string, number>() };
  stats.set(route, entry);
  entry.ms.push(ms);
  if (error !== null) entry.errors.set(error, (entry.errors.get(error) ?? 0) + 1);
  if (TRACE_FILE !== undefined) appendFileSync(TRACE_FILE, `${new Date().toISOString()},${route},${Math.round(ms)},${error ?? 'ok'}\n`);
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? 0;
}

function summary(): Record<string, { count: number; p50: number; p95: number; p99: number; max: number; over2s: number; errors: Record<string, number> }> {
  const out: Record<string, { count: number; p50: number; p95: number; p99: number; max: number; over2s: number; errors: Record<string, number> }> = {};
  for (const [route, entry] of [...stats].sort(([a], [b]) => a.localeCompare(b))) {
    const sorted = [...entry.ms].sort((a, b) => a - b);
    out[route] = {
      count: sorted.length,
      p50: Math.round(percentile(sorted, 50)),
      p95: Math.round(percentile(sorted, 95)),
      p99: Math.round(percentile(sorted, 99)),
      max: Math.round(sorted[sorted.length - 1] ?? 0),
      over2s: sorted.filter((ms) => ms > 2000).length,
      errors: Object.fromEntries(entry.errors),
    };
  }
  return out;
}

function report(): void {
  for (const [route, row] of Object.entries(summary())) {
    const errors = Object.entries(row.errors).map(([kind, n]) => `${kind}×${n}`).join(' ');
    log(`${route}: ${row.count} calls, p50 ${row.p50} ms, p95 ${row.p95} ms, max ${row.max} ms, over 2 s ${row.over2s}${errors === '' ? '' : `, errors ${errors}`}`);
  }
}

// ─────────────────────────────── HTTP ───────────────────────────────

class AgentHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string,
  ) {
    super(message);
  }
}

/** A rede, os 5xx e o 429 merecem outra tentativa (o `isRetryable` do agente de verdade). */
function retryable(error: unknown): boolean {
  return !(error instanceof AgentHttpError) || error.status >= 500 || error.status === 429 || error.status === 408;
}

/** POST com o token; a resposta é conferida com o esquema do protocolo (os dois lados validam). */
async function call<T>(path: string, body: unknown, schema: z.ZodType<T>, timeoutMs = TIMEOUT_MS): Promise<T> {
  const started = performance.now();
  let response: Response;
  try {
    response = await fetch(`${BASE}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    note(path, performance.now() - started, timedOut ? 'timeout' : 'network');
    throw error;
  }
  const payload: unknown = await response.json().catch(() => null);
  note(path, performance.now() - started, response.ok ? null : String(response.status));
  if (!response.ok) {
    const error = AgentErrorBody.safeParse(payload);
    throw new AgentHttpError(response.status, error.success ? error.data.error.code : null, error.success ? error.data.error.message : `HTTP ${response.status}`);
  }
  return schema.parse(payload);
}

/**
 * `call` com espera crescente nos erros que merecem outra tentativa (o `retry` do agente). Sem
 * `attempts`, tenta até o servidor responder — como o agente de verdade no fim da tarefa e, desde a
 * 0.8.1, nos frames ao vivo.
 */
async function callRetrying<T>(path: string, body: unknown, schema: z.ZodType<T>, attempts = Number.POSITIVE_INFINITY): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await call(path, body, schema);
    } catch (error) {
      if (!retryable(error) || attempt >= attempts) throw error;
      await sleep(Math.min(30_000, 1000 * 2 ** (attempt - 1)));
    }
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ─────────────────────────────── o trabalho ───────────────────────────────

function framesOf(task: ClaimedTask): number[] {
  if (task.frames === null) return [];
  const out: number[] = [];
  for (let frame = task.frames.start; frame <= task.frames.end; frame += task.frames.step) out.push(frame);
  return out;
}

function taskLabel(task: ClaimedTask, lane: number | null = null): string {
  const prefix = lane === null || LANES === 1 ? '' : `lane ${lane}: `;
  if (task.frames === null) return `${prefix}job #${task.job.number} scene`;
  const { start, end, step } = task.frames;
  return `${prefix}job #${task.job.number} frames ${start === end ? start : `${start}-${end}${step === 1 ? '' : `x${step}`}`}`;
}

/** O estado de uma tarefa: quando foi o último sinal de vida, e se o servidor pediu para ceder. */
interface Clock {
  last: number;
  yieldAsked: boolean;
}

/** Sinal de vida. `true`: o servidor mandou parar. Erro de rede não para o render (o aluguel segura). */
async function beat(task: ClaimedTask, framesDone: number, clock: Clock, label: string): Promise<boolean> {
  try {
    const reply = await call('/api/agent/heartbeat', { taskId: task.id, framesDone }, HeartbeatResponse);
    if (reply.stop) {
      log(`${label}: server said stop (${reply.reason}); dropping it`);
      return true;
    }
    if (reply.yield && !clock.yieldAsked) {
      clock.yieldAsked = true;
      log(`${label}: server asked to make room for an urgent job${YIELDS ? '; stopping at the end of this frame' : ' (ignored: --no-yield)'}`);
    }
    return false;
  } catch (error) {
    log(`${label}: heartbeat failed: ${describe(error)}`);
    return false;
  }
}

/** Espera `ms` em fatias, mandando sinal de vida quando dá a hora. `true`: mandaram parar. */
async function work(task: ClaimedTask, ms: number, framesDone: () => number, clock: Clock, heartbeatMs: number, label: string): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    await sleep(Math.max(0, Math.min(250, until - Date.now())));
    if (Date.now() - clock.last >= heartbeatMs) {
      clock.last = Date.now();
      if (await beat(task, framesDone(), clock, label)) return true;
    }
  }
  return false;
}

async function finish(task: ClaimedTask, body: CompleteRequestInput | FailRequestInput | YieldRequestInput, kind: 'complete' | 'fail' | 'yield', label: string): Promise<void> {
  try {
    if (kind === 'yield') {
      const reply = await callRetrying(`/api/agent/tasks/${task.id}/yield`, body, YieldResponse);
      log(`${label}: made room: ${reply.kept} frames kept, ${reply.requeued} back in the queue`);
    } else if (kind === 'complete') {
      await callRetrying(`/api/agent/tasks/${task.id}/complete`, body, CompleteResponse);
      if (!LIVE_FRAMES) log(`${label}: done`);
    } else {
      const reply = await callRetrying(`/api/agent/tasks/${task.id}/fail`, body, FailResponse);
      log(`${label}: reported a failure${reply.final ? ' (third one: the task is FAILED)' : ''}`);
    }
  } catch (error) {
    if (error instanceof AgentHttpError && error.status === 409) log(`${label}: not ours anymore (${error.code ?? '409'}), dropped`);
    else log(`${label}: could not report (${describe(error)})`);
  }
}

function fakeProbe(task: ClaimedTask): ProbeResult {
  const frames = { modo: 'manual', ...PROBE_RANGE };
  return {
    ok: true,
    cena: task.job.scene.file,
    versaoC4D: 2026400,
    segundosAbrindo: 0.6,
    render: { nome: 'My Render Setting', redshift: true, largura: 1920, altura: 1080, frames, formato: 'PNG' },
    camera: 'RS Camera',
    takes: [{ nome: 'Main', nivel: 0, principal: true, atual: true, marcado: false, render: 'My Render Setting', frames, largura: 1920, altura: 1080 }],
    assets: { total: 8, faltando: 1, faltandoEmUso: 0, lista: [{ arquivo: 'tex/unused_1.png', dono: 'Old material', usado: false }], resultado: 2 },
    segundosTotal: PROBE_SECONDS,
  };
}

async function runProbe(task: ClaimedTask, heartbeatMs: number): Promise<void> {
  const label = taskLabel(task);
  log(`${label}: reading the scene (attempt ${task.attempt})`);
  if (await work(task, PROBE_SECONDS * 1000, () => 0, { last: Date.now(), yieldAsked: false }, heartbeatMs, label)) return;
  if (FAIL_PROBE) {
    await finish(task, { error: 'c4dpy: the scene could not be opened (fake)', logTail: 'RENDE_PROBE {"ok": false}' }, 'fail', label);
    return;
  }
  await finish(task, { framesDone: 0, renderSeconds: PROBE_SECONDS, files: [], probe: fakeProbe(task) }, 'complete', label);
}

/**
 * Os arquivos "renderizados" de um frame: a imagem principal na raiz (a faixa do painel) e os AOVs
 * em `AOV/`. Com `--put`, o tamanho é o do arquivo que sobe de verdade.
 */
function fakeFrameFiles(task: ClaimedTask, frame: number): Array<{ name: string; bytes: number; frame: number }> {
  const base = task.job.name.replace(/[^A-Za-z0-9]+/gu, '_');
  const pad = String(frame).padStart(4, '0');
  return Array.from({ length: FILES_PER_FRAME }, (_, i) => ({
    name: i === 0 ? `${base}${pad}.png` : `AOV/${base}_AOV_${i}_${pad}.exr`,
    bytes: PUT ? FILE_BYTES : 16_000_000 + frame * 10 + i,
    frame,
  }));
}

function fakeFiles(task: ClaimedTask, frames: readonly number[]) {
  return frames.flatMap((frame) => fakeFrameFiles(task, frame));
}

/** O corpo de cada PUT com `--put`. */
const PUT_BODY = new Uint8Array(FILE_BYTES).fill(42);

/**
 * OS FRAMES AO VIVO de uma tarefa (o `live-frames.ts` do agente, sem disco): cada frame que termina
 * entra na fila; o da vez pede os links, "sobe" (`--upload-ms`, ou de verdade com `--put`) e é
 * registrado. Em ordem, um de cada vez; com o servidor fora, o frame espera e vai quando ele voltar
 * (0.8.1). O 409 para a fila, e o que não foi registrado vai no `complete`.
 */
class LiveQueue {
  saved = 0;
  private readonly queue: number[] = [];
  private working: Promise<void> | null = null;
  private stopped = false;
  /** O que já subiu: o nome → a chave. */
  private readonly keys = new Map<string, string>();

  constructor(
    private readonly task: ClaimedTask,
    private readonly label: string,
  ) {}

  push(frame: number): void {
    if (this.stopped) return;
    this.queue.push(frame);
    this.working ??= this.run();
  }

  private async run(): Promise<void> {
    try {
      while (this.queue.length > 0 && !this.stopped) await this.send(this.queue.shift() as number);
    } finally {
      this.working = null;
    }
  }

  private async send(frame: number): Promise<void> {
    const files = fakeFrameFiles(this.task, frame);
    try {
      const links = await callRetrying(`/api/agent/tasks/${this.task.id}/upload-urls`, { files: files.map((file) => ({ name: file.name, bytes: file.bytes })) }, UploadUrlsResponse);
      if (UPLOAD_MS > 0) await sleep(UPLOAD_MS);
      for (const link of links.files) {
        if (PUT) {
          const put = await fetch(link.url, { method: 'PUT', body: PUT_BODY, headers: { 'content-type': link.contentType } });
          await put.arrayBuffer().catch(() => undefined);
          if (!put.ok) throw new Error(`the bucket answered ${put.status} for ${link.name}`);
        }
        this.keys.set(link.name, link.key);
      }
      const body = { frame, files: files.map((file) => ({ name: file.name, bytes: file.bytes, key: this.keys.get(file.name) ?? '' })) };
      const reply = await callRetrying(`/api/agent/tasks/${this.task.id}/frames`, body, FrameResponse);
      this.saved = Math.max(this.saved, reply.framesSaved);
    } catch (error) {
      this.stopped = true;
      this.queue.length = 0;
      log(`${this.label}: frame ${frame} could not go to the farm now (${describe(error)}); the rest goes at the end`);
    }
  }

  /** A tarefa acabou: a fila termina (ou para, se mandaram parar). */
  async drain(stop = false): Promise<void> {
    if (stop) {
      this.stopped = true;
      this.queue.length = 0;
    }
    while (this.working !== null) await this.working;
  }

  /** O arquivo já subiu ao vivo: vai no `complete` com a chave de lá. */
  keyOf(name: string): string | undefined {
    return this.keys.get(name);
  }
}

async function runRender(task: ClaimedTask, heartbeatMs: number, lane: number): Promise<void> {
  const frames = framesOf(task);
  const label = taskLabel(task, lane);
  log(`${label}: rendering ${frames.length} frame${frames.length === 1 ? '' : 's'} (attempt ${task.attempt})${LIVE_FRAMES ? ', live' : ''}`);
  const clock: Clock = { last: Date.now(), yieldAsked: false };
  const live = LIVE_FRAMES && task.uploadOutputs ? new LiveQueue(task, label) : null;
  const started = Date.now();
  let done = 0;
  for (const frame of frames) {
    if (await work(task, SECONDS_PER_FRAME * 1000, () => done, clock, heartbeatMs, label)) {
      await live?.drain(true);
      return;
    }
    done += 1;
    live?.push(frame);
    // Cedendo: o frame atual terminou; o resto volta para a fila (o último frame segue o complete).
    if (YIELDS && clock.yieldAsked && done < frames.length) {
      log(`${label}: frame ${frames[done - 1] ?? '?'} done; making room after ${done} of ${frames.length}`);
      await live?.drain();
      const kept = frames.slice(0, done);
      const body: YieldRequestInput = { framesDone: done, renderSeconds: (Date.now() - started) / 1000, files: withKeys(fakeFiles(task, kept), live) };
      await finish(task, body, 'yield', label);
      return;
    }
  }
  await live?.drain();
  const doomed = frames.some((frame) => FAIL_FRAMES.has(frame)) || Math.random() < FAIL_RATE;
  if (doomed) {
    const lines = frames.map((frame) => `Rendering frame ${frame}…`).join('\n');
    await finish(task, { error: `Redshift crashed on frame ${frames[frames.length - 1] ?? '?'} (fake, exit code 1)`, logTail: `${lines}\nRedshift error: out of fake memory`, framesDone: done }, 'fail', label);
    return;
  }
  await finish(task, { framesDone: done, renderSeconds: frames.length * SECONDS_PER_FRAME, files: withKeys(fakeFiles(task, frames), live) }, 'complete', label);
}

/** Os arquivos do fim da tarefa, com a chave dos que já subiram ao vivo (o `complete` os aceita de novo). */
function withKeys(files: Array<{ name: string; bytes: number; frame: number }>, live: LiveQueue | null) {
  if (live === null) return files;
  return files.map((file) => {
    const key = live.keyOf(file.name);
    return key === undefined ? file : { ...file, key };
  });
}

/**
 * O LADO DE PROBE (marco 5): enquanto o lado de render renderiza, pede probe a cada `pollSeconds` e
 * "lê a cena" ao lado. Um por vez; o que começou termina.
 */
async function probeLane(pollMs: number, heartbeatMs: number): Promise<void> {
  while (laneOpen && !stopping) {
    if (rendering === 0) {
      await sleep(250);
      continue;
    }
    let task: ClaimedTask | null;
    try {
      task = (await call('/api/agent/claim', { slot: 'probe' }, ClaimResponse)).task;
    } catch (error) {
      log(`probe-side claim failed: ${describe(error)}`);
      await sleep(pollMs);
      continue;
    }
    if (task === null) {
      await sleep(pollMs);
      continue;
    }
    if (task.kind !== 'PROBE') {
      log(`${taskLabel(task)}: a render task on the probe side; giving it back and closing the probe side`);
      await call(`/api/agent/tasks/${task.id}/release`, {}, ReleaseResponse).catch(() => undefined);
      return;
    }
    log(`${taskLabel(task)}: reading the scene beside the render`);
    await runProbe(task, heartbeatMs);
  }
}

// ─────────────────────────────── o laço ───────────────────────────────

async function main(): Promise<void> {
  const helloBody: HelloRequestInput = {
    os: AGENT_OS,
    hostname: hostname(),
    agentVersion: 'fake-0.8.1',
    c4dVersion: '2026.4',
    gpuCount: Math.max(2, LANES),
    gpuNames: Array.from({ length: Math.max(2, LANES) }, () => 'Fake RTX 4090'),
    renderLanes: LANES,
  };
  const hello = await call('/api/agent/hello', helloBody, HelloResponse);
  name = hello.machine.name;
  const heartbeatMs = number('heartbeat-seconds', hello.heartbeatSeconds) * 1000;
  const lanes = Math.min(LANES, hello.renderLanes);
  log(`hello: lease ${hello.leaseSeconds} s, heartbeat ${heartbeatMs / 1000} s, poll ${hello.pollSeconds} s, ${lanes} lane${lanes === 1 ? '' : 's'}${hello.machine.enabled ? '' : ' (machine is disabled)'}`);
  const timer = REPORT_SECONDS === null ? null : setInterval(report, REPORT_SECONDS * 1000);
  const side = PROBE_SLOT && hello.probeSlot ? probeLane(hello.pollSeconds * 1000, heartbeatMs) : Promise.resolve();
  try {
    await Promise.all(Array.from({ length: lanes }, (_, lane) => renderSide(hello.pollSeconds, heartbeatMs, lane)));
  } finally {
    laneOpen = false;
    await side;
    if (timer !== null) clearInterval(timer);
  }
  report();
  if (STATS_FILE !== undefined) writeFileSync(STATS_FILE, `${JSON.stringify({ machine: name, lanes, seconds: Math.round((Date.now() - STARTED) / 1000), routes: summary() }, null, 2)}\n`);
  log('stopped');
}

async function renderSide(pollSeconds: number, heartbeatMs: number, lane: number): Promise<void> {
  let idleSince = Date.now();
  while (!stopping && !timeIsUp()) {
    let task: ClaimedTask | null;
    try {
      task = (await call('/api/agent/claim', { slot: 'render', lane }, ClaimResponse)).task;
    } catch (error) {
      if (error instanceof AgentHttpError && error.status === 401) throw error;
      log(`lane ${lane}: claim failed: ${describe(error)}`);
      await sleep(pollSeconds * 1000);
      continue;
    }
    if (task === null) {
      if (EXIT_WHEN_IDLE !== null && Date.now() - idleSince >= EXIT_WHEN_IDLE * 1000) {
        log(`lane ${lane}: no task for ${EXIT_WHEN_IDLE} s, exiting`);
        return;
      }
      await sleep(pollSeconds * 1000);
      continue;
    }
    if (task.kind === 'PROBE') await runProbe(task, heartbeatMs);
    else {
      rendering += 1;
      try {
        await runRender(task, heartbeatMs, lane);
      } finally {
        rendering -= 1;
      }
    }
    idleSince = Date.now();
  }
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (stopping) process.exit(130);
    log(`got ${signal}: finishing the current task, then exiting (again to quit now)`);
    stopping = true;
  });
}

main().catch((error: unknown) => {
  console.error(`[${name}] ${describe(error)}`);
  process.exitCode = 1;
});
