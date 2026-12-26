/**
 * O TESTE DE RECEITA NO AGENTE (21/12/2026, etapa 4 de notas internas).
 *
 * O admin manda uma receita (salva ou não) para esta máquina pelo `test_recipe` do MCP. A pista 0 pega o teste
 * entre uma tarefa e outra (`tests/claim`) e:
 *
 *   1. confere o YAML (a mesma conferência do servidor);
 *   2. procura o programa (`detect`): no adaptador `c4d`, o `Commandline` deste C4D; nos outros, os caminhos
 *      de `detect.executable` deste sistema, um nome sem `/` no PATH; e pergunta a versão (`detect.version`);
 *   3. com a cena de um job: baixa a cena (o mesmo cache das tarefas) e renderiza UM frame com o
 *      comando da receita, lendo o log com as regras dela;
 *   4. devolve o comando exato, as linhas que bateram com cada padrão do `log:`, os arquivos que saíram, o fim
 *      do log e uma frase do que deu errado; a imagem do frame sobe para o R2 e vira a miniatura.
 *
 * O teste não é tarefa de job: não tem sinal de vida, não conta falha e não sobe frame para job nenhum. A pasta
 * dele (`<workDir>/tests/<id>`) some no fim; o log fica em `logs/tests/<id>.log`.
 */

import { execFile } from 'node:child_process';
import { mkdir, rm, stat } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';

import type { ClaimedTask, ClaimedTest, RecipeTestResultInput, TestStep } from '../src/lib/agent/protocol';
import { MAX_TEST_PREVIEW_BYTES, TEST_LOG_BYTES } from '../src/lib/agent/protocol';
import type { Recipe } from '../src/lib/recipes/schema';
import { validateRecipe } from '../src/lib/recipes/validate';

import { AgentHttpError, isRetryable } from './api';
import { retry } from './backoff';
import { renderLaunch, type LaunchSpec } from './c4d';
import { describe } from './logger';
import { outputBase, walkFiles } from './outputs';
import { startProcess, type RunningProcess } from './process';
import { buildCommand, buildEnv, fill, rulesFor, versionIn, wrapShell, type LogRules, type Values } from './recipe';
import { prepareScene } from './scene';
import type { TaskContext } from './task';
import { putFile } from './transfer';

/** Como o teste terminou, para o laço da pista. */
export type TestEnd = 'reported' | 'unreported' | 'unauthorized';

/** O que o agente achou do programa. */
export interface Found {
  readonly found: boolean;
  readonly exe: string | null;
  readonly version: string | null;
  readonly looked: string[];
  readonly note: string | null;
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** Um nome sem pasta (`blender`) procurado no PATH, como o shell faria (no Windows, com `.exe` e `.cmd`). */
async function inPath(name: string, env: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform): Promise<string | null> {
  const dirs = (env['PATH'] ?? env['Path'] ?? '').split(delimiter).filter((dir) => dir !== '');
  const names = platform === 'win32' && !/\.[a-z0-9]+$/iu.test(name) ? [`${name}.exe`, `${name}.cmd`, `${name}.bat`, name] : [name];
  for (const dir of dirs) {
    for (const candidate of names) {
      const path = join(dir, candidate);
      if (await isFile(path)) return path;
    }
  }
  return null;
}

/** Roda um comando curto (a versão), até 60 s, e devolve a saída e o erro juntos. */
function runShort(program: string, args: readonly string[]): Promise<string> {
  const launch = wrapShell(program, args);
  return new Promise((resolve) => {
    execFile(launch.command, launch.args, { timeout: 60_000, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      resolve(`${String(stdout)}\n${String(stderr)}${error === null ? '' : `\n${error.message}`}`);
    });
  });
}

export interface FindOptions {
  readonly platform: NodeJS.Platform;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** O `Commandline` e a versão deste C4D (o adaptador `c4d`). */
  readonly c4d: { readonly commandline: string; readonly version: string | null } | null;
  /** A versão do Redshift que o agente conhece (a do console do último render). */
  readonly redshiftVersion: string | null;
  /** Pergunta a versão ao programa (os testes trocam). */
  readonly ask?: (program: string, args: readonly string[]) => Promise<string>;
}

/** O `detect` da receita nesta máquina: o programa e a versão. */
export async function findProgram(recipe: Recipe, options: FindOptions): Promise<Found> {
  const looked: string[] = [];
  let exe: string | null = null;
  if (recipe.adapter === 'c4d') {
    if (options.c4d === null) return { found: false, exe: null, version: null, looked, note: 'This machine has no Cinema 4D the agent can use.' };
    looked.push(options.c4d.commandline);
    if (await isFile(options.c4d.commandline)) exe = options.c4d.commandline;
  } else {
    const platform = options.platform === 'win32' || options.platform === 'darwin' ? options.platform : 'linux';
    const candidates = recipe.detect.executable?.[platform] ?? [];
    if (candidates.length === 0) return { found: false, exe: null, version: null, looked, note: `detect.executable has no path for ${platform}.` };
    for (const candidate of candidates) {
      if (/[\\/]/u.test(candidate) || isAbsolute(candidate)) {
        looked.push(candidate);
        if (await isFile(candidate)) {
          exe = candidate;
          break;
        }
      } else {
        looked.push(`${candidate} (in PATH)`);
        const hit = await inPath(candidate, options.env, options.platform);
        if (hit !== null) {
          exe = hit;
          break;
        }
      }
    }
  }
  if (exe === null) return { found: false, exe: null, version: null, looked, note: 'The program is not in any of these places on this machine.' };
  return { found: true, exe, version: await versionOf(recipe, exe, options), looked, note: recipe.adapter === 'c4d' ? `Cinema 4D ${options.c4d?.version ?? '(version unknown)'}` : null };
}

async function versionOf(recipe: Recipe, exe: string, options: FindOptions): Promise<string | null> {
  const detect = recipe.detect.version;
  if (detect === undefined) return null;
  const fromEnv = detect.env === undefined ? undefined : options.env[detect.env]?.trim();
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv.slice(0, 64);
  if (detect.command !== undefined && recipe.adapter !== 'c4d') {
    const filled = buildCommand(detect.command, { exe });
    const [program, ...args] = filled;
    if (program !== undefined) return versionIn(await (options.ask ?? runShort)(program, args), recipe);
  }
  // O Redshift: a versão vem do console do render (`detect.version.log`); a que o agente já viu serve.
  if (detect.log !== undefined) return options.redshiftVersion;
  return null;
}

/** As linhas do log que bateram com cada padrão da receita (as primeiras de cada). */
export class LogMatches {
  readonly frameStarted: string[] = [];
  readonly frameDone: string[] = [];
  readonly error: string[] = [];
  readonly warning: string[] = [];
  readonly noLicense: string[] = [];
  readonly nodeError: string[] = [];
  progressCount = 0;
  progressLast: string | null = null;

  constructor(
    private readonly recipe: Recipe,
    private readonly rules: LogRules,
  ) {}

  /** Lê uma linha. Devolve a linha que deve parar o programa (erro, sem licença, a máquina), ou `null`. */
  see(raw: string): string | null {
    const line = raw.trim();
    if (line === '') return null;
    const keep = (list: string[]): void => {
      if (list.length < 20) list.push(line.slice(0, 1000));
    };
    if (this.rules.frameStarted?.test(line) === true) keep(this.frameStarted);
    if (this.rules.progress?.test(line) === true) {
      this.progressCount += 1;
      this.progressLast = line.slice(0, 1000);
    }
    if (this.rules.frameDone.test(line)) keep(this.frameDone);
    const has = (markers: readonly string[] | undefined): boolean => (markers ?? []).some((marker) => line.includes(marker));
    if (has(this.recipe.log.warning)) keep(this.warning);
    if (has(this.recipe.log.node_error)) {
      keep(this.nodeError);
      return line;
    }
    if (has(this.recipe.log.no_license)) {
      keep(this.noLicense);
      return line;
    }
    if (has(this.recipe.log.error)) {
      keep(this.error);
      return line;
    }
    return null;
  }

  toJson(): NonNullable<RecipeTestResultInput['matches']> {
    return {
      frameStarted: this.frameStarted,
      progress: { count: this.progressCount, last: this.progressLast },
      frameDone: this.frameDone,
      error: this.error,
      warning: this.warning,
      noLicense: this.noLicense,
      nodeError: this.nodeError,
    };
  }
}

/** O padrão de `outputs` (com `*`) numa expressão, contra o caminho inteiro com `/`. */
export function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.replace(/\\/gu, '/');
  const escaped = normalized.replace(/[.+?^${}()|[\]\\]/gu, '\\$&').replace(/\*/gu, '[^/]*');
  return new RegExp(`^${escaped}$`, 'u');
}

/** As imagens que viram miniatura, na ordem de preferência. */
const PREVIEW_EXTENSIONS = /\.(png|jpe?g)$/iu;

/** O caminho com `/` (o padrão de `outputs` compara assim). */
const slashes = (path: string): string => path.replace(/\\/gu, '/');

interface Run {
  readonly step: TestStep;
  readonly process: RunningProcess;
  readonly fatal: string | null;
}

/** Roda o render, lendo o log com as regras da receita. Para na linha de erro e no tempo. */
async function runStep(spec: LaunchSpec, logFile: string, title: string, matches: LogMatches, signal: AbortSignal, timedOut: () => boolean): Promise<Run> {
  let fatal: string | null = null;
  let proc: RunningProcess | null = null;
  proc = startProcess(spec, {
    logFile,
    header: [``, `[rende-agent] ${title}: ${[spec.command, ...spec.args].join(' ')}`, `[rende-agent] in ${spec.cwd}`],
    tailChars: TEST_LOG_BYTES,
    onLine: (line) => {
      const stop = matches.see(line);
      if (stop !== null && fatal === null) {
        fatal = stop;
        void proc?.kill('fatal');
      }
    },
  });
  const running = proc;
  const onAbort = (): void => void running.kill(timedOut() ? 'timeout' : 'stopping');
  if (signal.aborted) onAbort();
  else signal.addEventListener('abort', onAbort, { once: true });
  const result = await running.done;
  signal.removeEventListener('abort', onAbort);
  return {
    process: running,
    fatal,
    step: {
      command: [spec.command, ...spec.args],
      env: { ...spec.env },
      exitCode: result.exitCode,
      signal: result.signal,
      seconds: result.seconds,
      stoppedBecause: result.spawnError === null ? result.killedBecause : `could not start: ${result.spawnError}`.slice(0, 40),
    },
  };
}

/**
 * Roda o teste e devolve o resultado (sem mandar). O resultado diz sempre uma frase (`reason`), e `passed` só
 * quando tudo o que dava para conferir deu certo.
 */
export async function testRecipe(test: ClaimedTest, ctx: TaskContext, signal: AbortSignal, timedOut: () => boolean): Promise<{ result: RecipeTestResultInput; preview: string | null }> {
  const checked = validateRecipe(test.yaml);
  if (checked.recipe === null) {
    const errors = checked.errors.map((issue) => `${issue.path === '' ? '' : `${issue.path}: `}${issue.message}${issue.line === undefined ? '' : ` (line ${issue.line})`}`.slice(0, 1000)).slice(0, 50);
    return { result: { passed: false, reason: 'The recipe does not pass the check on this agent.', recipeErrors: errors, detect: { found: false, exe: null, version: null } }, preview: null };
  }
  const recipe = checked.recipe;
  const found = await findProgram(recipe, {
    platform: ctx.install.platform,
    env: process.env,
    c4d: { commandline: ctx.install.commandline, version: ctx.install.version },
    redshiftVersion: ctx.redshift?.value ?? null,
  });
  const detect = { found: found.found, exe: found.exe, version: found.version, looked: found.looked.slice(0, 40), note: found.note };
  if (!found.found || found.exe === null) return { result: { passed: false, reason: `${recipe.name} was not found on this machine. ${found.note ?? ''}`.trim(), detect }, preview: null };
  if (test.scene === null || test.frame === null) {
    return { result: { passed: true, reason: `Found ${found.exe}${found.version === null ? '' : ` (version ${found.version})`}. No job was given, so no frame was rendered.`, detect }, preview: null };
  }
  if (recipe.adapter !== 'c4d' && recipe.render.command === undefined) return { result: { passed: false, reason: 'render.command is missing: this adapter needs it.', detect }, preview: null };

  const label = `test ${test.id}`;
  const dir = join(ctx.config.workDir, 'tests', test.id);
  const outDir = join(dir, 'out');
  const workDir = join(dir, 'work');
  const logFile = join(ctx.config.workDir, 'logs', 'tests', `${test.id}.log`);
  await rm(dir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  await mkdir(workDir, { recursive: true });

  const job = {
    id: `test-${test.id}`,
    number: test.scene.jobNumber,
    name: `test ${test.id}`,
    scene: { file: test.scene.file, key: test.scene.key, bytes: test.scene.bytes, hash: test.scene.hash, url: test.scene.url },
    take: test.take,
    takeInName: false,
    c4dVersion: null,
  } satisfies ClaimedTask['job'];
  let scene;
  try {
    ctx.logger.info(`${label}: getting the scene of job #${test.scene.jobNumber}`);
    scene = await prepareScene(job, { workDir: ctx.config.workDir, allowLocalScenes: ctx.config.allowLocalScenes, windows: ctx.install.platform === 'win32', signal, prefsRoot: ctx.prefsRoot ?? null, log: (line) => ctx.logger.info(`${label}: ${line}`) });
  } catch (error) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    return { result: { passed: false, reason: `Could not get the scene of job #${test.scene.jobNumber}: ${describe(error)}`.slice(0, 2000), detect }, preview: null };
  }

  const matches = new LogMatches(recipe, rulesFor(recipe));
  const gpus = ctx.gpus ?? [];
  const base = outputBase(test.scene.file, null);
  const values: Record<string, string> = {
    exe: found.exe,
    scene: scene.file,
    frame: String(test.frame),
    start: String(test.frame),
    end: String(test.frame),
    step: '1',
    take: test.take ?? '',
    out_dir: outDir,
    out_base: base,
    work_dir: workDir,
    gpu: gpus.length === 0 ? '' : String(gpus[0]),
    gpus: gpus.join(','),
    c4d_dir: ctx.install.dir,
    c4dpy: ctx.install.c4dpy,
  };
  try {
    let spec: LaunchSpec;
    if (recipe.adapter === 'c4d') {
      spec = renderLaunch(ctx.install, { scene: scene.file, start: test.frame, end: test.frame, step: 1, take: test.take, outDir, base, gpus, redshiftLog: ctx.config.redshiftLog }, ctx.arch, recipe);
    } else {
      const [program, ...args] = buildCommand(recipe.render.command ?? [], values as Values);
      if (program === undefined) return { result: { passed: false, reason: 'render.command is empty.', detect }, preview: null };
      spec = { ...wrapShell(program, args), cwd: outDir, env: buildEnv(recipe.render.env, values as Values) };
    }
    ctx.logger.info(`${label}: rendering frame ${test.frame} with ${recipe.name}`);
    const ran = await runStep(spec, logFile, 'render', matches, signal, timedOut);

    const files = (await walkFiles(outDir)).sort((a, b) => a.name.localeCompare(b.name));
    const expected = recipe.outputs === undefined ? (recipe.adapter === 'c4d' ? `${outDir}/${base}*` : null) : fill(recipe.outputs, values);
    const pattern = expected === null ? null : globToRegExp(slashes(expected));
    const fullName = (name: string): string => slashes(join(outDir, name));
    const matched = pattern === null ? files.length : files.filter((file) => pattern.test(fullName(file.name))).length;
    const outputs = { files: files.slice(0, 200).map((file) => ({ name: file.name.slice(0, 1024), bytes: file.bytes })), expected: expected === null ? null : slashes(expected), matched };

    const failure =
      stepFailure('The render', ran, timedOut()) ??
      (matches.frameDone.length === 0 ? `The program ended, but no log line matched log.frame_done (${recipe.log.frame_done}).` : null) ??
      (files.length === 0 ? `The render left no file in ${outDir}.` : null) ??
      (matched === 0 ? `None of the ${files.length} file${files.length === 1 ? '' : 's'} matches outputs (${expected ?? ''}).` : null);
    const pick = files.filter((file) => PREVIEW_EXTENSIONS.test(file.name) && file.bytes <= MAX_TEST_PREVIEW_BYTES && (pattern === null || pattern.test(fullName(file.name))));
    const preview = pick.length === 0 ? null : join(outDir, (pick.find((file) => !file.name.includes('/')) ?? pick[0])?.name ?? '');
    const rendered = failure === null ? `Frame ${test.frame} rendered in ${ran.step.seconds} s with ${found.exe}${found.version === null ? '' : ` (${found.version})`}: ${matched} file${matched === 1 ? '' : 's'}.` : failure;
    return {
      result: { passed: failure === null, reason: rendered, detect, render: ran.step, matches: matches.toJson(), outputs, logTail: ran.process.tail(TEST_LOG_BYTES) },
      preview,
    };
  } finally {
    scene.release();
  }
}

/** A frase de um passo que não deu certo, ou `null`. */
function stepFailure(what: string, ran: Run, timedOut: boolean): string | null {
  const { step } = ran;
  if (step.stoppedBecause?.startsWith('could not start') === true) return `${what} ${step.stoppedBecause} (${step.command[0] ?? ''}).`;
  if (step.stoppedBecause === 'timeout' || timedOut) return `${what} took longer than the test time and was stopped.`;
  if (step.stoppedBecause === 'stopping') return 'The agent stopped in the middle of the test.';
  if (ran.fatal !== null) return `${what} printed a line that the recipe calls an error: ${ran.fatal}`.slice(0, 2000);
  if (step.exitCode !== 0) {
    const last = ran.process.lastLine();
    return `${what} exited with ${step.exitCode === null ? `signal ${step.signal ?? '?'}` : `code ${step.exitCode}`}${last === null ? '' : `. Last line: ${last}`}`.slice(0, 2000);
  }
  return null;
}

/**
 * O teste inteiro, como a pista 0 chama: roda (com o tempo do teste), sobe a imagem, manda o resultado e
 * apaga a pasta. O agente parando no meio: manda o que tem, sem insistir.
 */
export async function runRecipeTest(test: ClaimedTest, ctx: TaskContext): Promise<TestEnd> {
  const label = `test ${test.id}`;
  const api = ctx.api;
  if (api.testComplete === undefined) return 'unreported';
  const timer = AbortSignal.timeout(test.timeoutMinutes * 60_000);
  const signal = AbortSignal.any([ctx.shutdown, timer]);
  ctx.logger.info(`${label}: an admin is testing a renderer recipe on this machine (up to ${test.timeoutMinutes} min)`);
  let outcome: { result: RecipeTestResultInput; preview: string | null };
  try {
    outcome = await testRecipe(test, ctx, signal, () => timer.aborted);
  } catch (error) {
    outcome = { result: { passed: false, reason: `The agent could not run the test: ${describe(error)}`.slice(0, 2000), detect: { found: false, exe: null, version: null } }, preview: null };
  }
  if (outcome.preview !== null && api.testPreviewUrl !== undefined && !ctx.shutdown.aborted) {
    try {
      const file = outcome.preview;
      const info = await stat(file);
      const name = file.split(/[\\/]/u).pop() ?? 'frame.png';
      const link = await api.testPreviewUrl(test.id, { name, bytes: info.size });
      await putFile(link.url, file, link.contentType, { signal: ctx.shutdown });
    } catch (error) {
      ctx.logger.warn(`${label}: could not send the picture of the frame (${describe(error)})`);
    }
  }
  await rm(join(ctx.config.workDir, 'tests', test.id), { recursive: true, force: true }).catch(() => undefined);
  const complete = api.testComplete;
  try {
    await retry(() => complete(test.id, { result: outcome.result }), { maxAttempts: ctx.shutdown.aborted ? 1 : 5, isRetryable, backoff: { maxMs: 10_000 } });
  } catch (error) {
    if (error instanceof AgentHttpError && error.status === 401) return 'unauthorized';
    ctx.logger.warn(`${label}: could not send the result (${describe(error)})`);
    return 'unreported';
  }
  ctx.logger.info(`${label}: ${outcome.result.passed ? 'PASSED' : 'FAILED'}: ${outcome.result.reason}`);
  return 'reported';
}

