/**
 * O LAÇO DO AGENTE — se apresentar, pedir tarefa, rodar, e de novo.
 *
 *   1. Trava a pasta de trabalho (dois agentes na mesma pasta brigariam pelas mesmas saídas) e
 *      escreve nela o `c4d/probe.py` que veio embutido no executável.
 *   2. `hello`: o sistema, o nome, as versões (do agente e do C4D) e as GPUs. Volta o nome da
 *      máquina e os tempos (sinal de vida, espera da fila, aluguel). Servidor fora do ar: tenta de
 *      novo, com espera crescente, até ele voltar.
 *   3. Pede tarefa a cada `pollSeconds`; com tarefa, `runTask` (`task.ts`) faz o resto.
 *   4. O agente vai parar (Ctrl-C, SIGTERM): `runTask` mata o C4D e devolve a tarefa (`release`);
 *      sem tarefa, sai na hora.
 *
 * OS DOIS LADOS (marco 5): o laço acima é o lado de RENDER (pega probe ou render, com o probe na
 * frente). Enquanto ele renderiza, o lado de PROBE (`ProbeLane`) pede probe a cada `pollSeconds` e
 * lê a cena ao lado — um probe por vez, cada tarefa com o próprio sinal de vida. O probe que começou
 * termina mesmo que o render acabe antes. Só com um servidor que aceita o lado de probe
 * (`hello.probeSlot`): o de antes trataria o pedido como um agente que reiniciou e devolveria o
 * render para a fila.
 *
 * AS PISTAS (0.8.0, `lanes.ts`): o lado de render pode ter várias pistas (`renderLanes`), cada uma
 * com as GPUs dela e o laço dela (pedir com a pista no `claim`, rodar, de novo), ao mesmo tempo: uma
 * usa a CPU enquanto a outra usa as GPUs. O lado de probe continua um só por máquina, e lê cenas
 * enquanto ALGUMA pista renderiza. Só com um servidor que aceita as pistas (`hello.renderLanes`): o de
 * antes trataria o pedido da segunda pista como um agente que reiniciou e devolveria a tarefa da
 * primeira para a fila — com ele, o agente roda uma pista só, com todas as GPUs.
 *
 * O DISCO (0.12.0, `disk.ts`): ao ligar, a arrumação de sempre (o cache sem uso há dias, os crashes
 * velhos do C4D). Os jobs cuja cena não coube aqui (`NoRoomJobs`, um para o agente inteiro) vão em
 * todo `claim`, das pistas e do lado de probe, para o servidor pular.
 *
 * "UPDATE AGENT" (marco 8, `update.ts`): o servidor avisa no `claim` ou no sinal de vida; o agente para
 * tudo na hora, como no Ctrl-C (as tarefas voltam para a fila), baixa e troca o executável, e sai com
 * `EXIT_UPDATE` — a tarefa agendada do Windows o religa.
 *
 * Token recusado (401) não melhora tentando de novo: o agente sai com o código 78 (configuração) e
 * a frase do servidor.
 */

import { mkdir, open, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { ClaimedTask, MachineTelemetry } from '../src/lib/agent/protocol';

import { AgentHttpError, isRetryable, type AgentApi } from './api';
import { backoffDelay, retry, sleep } from './backoff';
import { hasC4d, type C4dInstall } from './c4d';
import { ConfigError, type AgentConfig, type Platform } from './config';
import { formatBytes, freeBytes, NoRoomJobs, tidy } from './disk';
import { EXIT_RELEASED, statusLoop } from './maintenance';
import { EXIT_UPDATE } from './update';
import { describeLanes, planLanes, type LanePlan } from './lanes';
import { REDSHIFT_RECIPE } from './recipe';
import { detectRedshiftVersion, RedshiftVersion } from './redshift-version';
import { describe, type Logger } from './logger';
import { agentOs } from './system';
import { LicenseGate } from './license';
import { findProgram, runRecipeTest } from './recipe-test';
import { FarmRecipes } from './farm-recipes';
import { claimWants, runTask, taskLabel, type TaskContext } from './task';
import { AGENT_VERSION } from './version';

/** O código de saída de "a configuração (ou o token) está errada" (`EX_CONFIG`). */
export const EXIT_CONFIG = 78;

export interface AgentDeps {
  readonly config: AgentConfig;
  readonly install: C4dInstall;
  readonly api: AgentApi;
  readonly logger: Logger;
  readonly platform: Platform;
  readonly arch: string;
  readonly hostname: string;
  /** O texto do `c4d/probe.py`, embutido no executável. */
  readonly probeScript: string;
  readonly gpus: () => Promise<string[]>;
  readonly shutdown: AbortSignal;
  /** Sai depois de tanto tempo sem tarefa (teste). `null`: nunca. */
  readonly exitWhenIdleSeconds: number | null;
  /** A pasta de preferências do C4D, com os `_bugreports` (0.12.0). `null` ou ausente: não mexe. */
  readonly prefsRoot?: string | null;
  /** Dispara quando o admin pede "Update agent" (marco 8): o agente para tudo, como no Ctrl-C, e se troca. */
  readonly update?: AbortSignal;
  /** Baixa, confere e troca o executável (`update.ts`); devolve o `--version` do novo. */
  readonly selfUpdate?: () => Promise<string>;
  /** Dispara quando o admin pede "Restart machine" (marco 9): o agente para tudo e reinicia o computador. */
  readonly restart?: AbortSignal;
  /** O laço do estado chama quando o servidor pede o reinício (`maintenance.ts`). */
  readonly onRestart?: () => void;
  /** Reinicia o computador (`restartComputer`). */
  readonly restartComputer?: () => Promise<void>;
  /** O estado da máquina, a cada 30 s (`telemetry.ts`). Ausente: o agente não manda o estado. */
  readonly collectTelemetry?: () => Promise<MachineTelemetry>;
  /** Dispara quando o admin pede "Shut down" da máquina da nuvem (marco 11): o agente para tudo e devolve a licença. */
  readonly release?: AbortSignal;
  /** O laço do estado chama quando o servidor pede a devolução (`maintenance.ts`). */
  readonly onRelease?: () => void;
  /** Devolve a licença da Maxon (`releaseMaxonLicense`). */
  readonly releaseLicense?: () => Promise<void>;
  /** Pega uma licença livre da conta da Maxon (`assignMaxonLicense`, 15/12/2026). `true`: a máquina tem licença. */
  readonly assignLicense?: () => Promise<boolean>;
}

/**
 * A IDENTIDADE de um processo no Linux: o boot e a hora em que ele nasceu. `null` onde não há `/proc`
 * ou quando ele não existe. Só o número não basta (24/12/2026): depois de uma queda de luz, o número do
 * agente morto era de uma thread da área de trabalho (o `kill(pid, 0)` aceita thread), e a
 * TOWER-02 não voltou.
 */
export async function processIdentity(pid: number, procDir = '/proc'): Promise<string | null> {
  try {
    const boot = (await readFile(join(procDir, 'sys', 'kernel', 'random', 'boot_id'), 'utf8')).trim();
    const line = await readFile(join(procDir, String(pid), 'stat'), 'utf8');
    // O nome vem entre parênteses e pode ter espaço; depois dele, a hora de início é o 20º campo.
    const started = line.slice(line.lastIndexOf(')') + 1).trim().split(/\s+/u)[19];
    return boot === '' || started === undefined ? null : `${boot}:${started}`;
  } catch {
    return null;
  }
}

/**
 * Um agente por pasta de trabalho. A trava velha (o agente morreu) é tomada. A trava guarda o número e,
 * no Linux, a identidade: o mesmo número com outra identidade é outro programa.
 */
export async function lockWorkDir(workDir: string, isAlive: (pid: number) => boolean, identityOf: (pid: number) => Promise<string | null> = processIdentity): Promise<() => Promise<void>> {
  const file = join(workDir, 'agent.lock');
  const own = await identityOf(process.pid);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const handle = await open(file, 'wx');
      await handle.writeFile(own === null ? `${process.pid}\n` : `${process.pid}\n${own}\n`);
      await handle.close();
      return async () => {
        await rm(file, { force: true });
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const [first = '', identity = ''] = (await readFile(file, 'utf8').catch(() => '')).trim().split(/\s+/u);
      const pid = Number(first);
      const reused = identity !== '' && own !== null && (await identityOf(pid)) !== identity;
      if (Number.isInteger(pid) && pid > 0 && pid !== process.pid && !reused && isAlive(pid)) {
        throw new ConfigError(`Another Rende agent (pid ${pid}) is using ${workDir}. Stop it first, or give this one another workDir. (If that process is not an agent, delete ${file}.)`);
      }
      await rm(file, { force: true });
    }
  }
  throw new Error(`Could not lock ${workDir}.`);
}

/**
 * O LADO DE PROBE (marco 5): enquanto o lado de render renderiza, pede probe a cada `pollSeconds` e
 * roda o que vier ao lado. Um por vez; o probe que começou termina mesmo que o render acabe antes.
 */
export class ProbeLane {
  /** Quantas pistas de render estão renderizando agora (0.8.0: pode ser mais de uma). */
  private rendering = 0;
  private wake: (() => void) | null = null;
  private readonly closing = new AbortController();
  /** Para as esperas: o agente parando, ou o lado de probe fechando. */
  private readonly halt: AbortSignal;
  /** Um probe rodando agora. */
  busy = false;
  /** O laço do lado de probe; termina depois de `close()` (com o probe da vez entregue ou devolvido). */
  readonly done: Promise<void>;

  constructor(
    private readonly api: AgentApi,
    private readonly ctx: TaskContext,
    private readonly pollSeconds: number,
  ) {
    this.halt = AbortSignal.any([ctx.shutdown, this.closing.signal]);
    this.halt.addEventListener('abort', () => this.poke(), { once: true });
    this.done = this.loop();
  }

  /** Uma pista de render começou (`true`) ou terminou (`false`) um render. Lê cenas enquanto alguma renderiza. */
  setRendering(on: boolean): void {
    this.rendering = Math.max(0, this.rendering + (on ? 1 : -1));
    this.poke();
  }

  /** Não pede mais nada; o probe da vez termina. */
  close(): void {
    this.closing.abort();
  }

  private poke(): void {
    const wake = this.wake;
    this.wake = null;
    wake?.();
  }

  /** Espera um render começar (ou o lado fechar). */
  private async untilRendering(): Promise<void> {
    while (this.rendering === 0 && !this.halt.aborted) {
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
    }
  }

  private async loop(): Promise<void> {
    const { logger } = this.ctx;
    let failures = 0;
    while (!this.halt.aborted) {
      await this.untilRendering();
      if (this.halt.aborted) return;
      // Sem licença da Maxon (15/12/2026): não pede nada até a pausa acabar.
      const licenseWait = this.ctx.license?.waitMs() ?? 0;
      if (licenseWait > 0) {
        await sleep(Math.min(licenseWait, this.pollSeconds * 1000), this.halt);
        continue;
      }
      let task: ClaimedTask | null;
      try {
        task = await this.api.claim('probe', 0, this.ctx.noRoom?.list() ?? [], claimWants(this.ctx), this.ctx.redshift?.value);
        failures = 0;
      } catch (error) {
        if (error instanceof AgentHttpError && error.status === 401) return; // O lado de render diz e sai.
        failures += 1;
        if (failures === 1 || failures % 10 === 0) logger.warn(`could not ask for a scene to read beside the render (${describe(error)})`);
        await sleep(backoffDelay(failures, { maxMs: 60_000 }), this.halt);
        continue;
      }
      if (task === null) {
        await sleep(this.pollSeconds * 1000, this.halt);
        continue;
      }
      if (task.kind !== 'PROBE') {
        // Nunca deveria vir (o servidor só dá probe neste lado): devolve e fecha o lado de probe.
        logger.warn(`${taskLabel(task)}: the server gave a render task to the probe side; giving it back and not reading scenes beside renders anymore`);
        await this.api.release(task.id).catch(() => undefined);
        return;
      }
      logger.info(`${taskLabel(task)}: reading the scene beside the render`);
      this.busy = true;
      try {
        if ((await runTask(task, this.ctx)) === 'unauthorized') return;
      } finally {
        this.busy = false;
      }
    }
  }
}

export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export async function runAgent(input: AgentDeps): Promise<number> {
  // "Update agent" (marco 8) e "Restart machine" (marco 9) param tudo como o Ctrl-C: as tarefas voltam
  // para a fila, e no fim o agente se troca, ou reinicia o computador.
  const signals = [input.shutdown, input.update, input.restart, input.release].filter((signal): signal is AbortSignal => signal !== undefined);
  const stopping = signals.length === 1 ? input.shutdown : AbortSignal.any(signals);
  const deps: AgentDeps = { ...input, shutdown: stopping };
  const code = await runUntilStopped(deps);
  if (input.shutdown.aborted) return code;
  if (input.release?.aborted === true) return releaseAndExit(deps, input);
  if (input.restart?.aborted === true && input.restartComputer !== undefined) {
    deps.logger.setFile(join(deps.config.workDir, 'logs', 'agent.log'));
    try {
      await input.restartComputer();
      deps.logger.info('the computer restarts in a few seconds; the agent comes back after the boot');
    } catch (error) {
      deps.logger.error(`could not restart the computer (${describe(error)}); the agent starts again`);
    } finally {
      deps.logger.setFile(null);
    }
    return EXIT_UPDATE;
  }
  if (input.update?.aborted !== true || input.selfUpdate === undefined) return code;
  // O log do agente fechou com o laço: a troca vai para ele também.
  deps.logger.setFile(join(deps.config.workDir, 'logs', 'agent.log'));
  try {
    deps.logger.info('downloading the new agent');
    const said = await input.selfUpdate();
    deps.logger.info(`updated: ${said}; the agent starts again in a few minutes`);
  } catch (error) {
    deps.logger.error(`could not update the agent (${describe(error)}); it starts again with this version`);
  } finally {
    deps.logger.setFile(null);
  }
  return EXIT_UPDATE;
}

/**
 * O "Shut down" da nuvem (marco 11), depois de tudo parado (as tarefas já voltaram para a fila): devolve a
 * licença da Maxon, conta ao servidor no último estado e sai com `EXIT_RELEASED` — o serviço não religa,
 * e o worker apaga a VM. Se a devolução falha, conta também: o servidor apaga a VM e manda o email.
 */
async function releaseAndExit(deps: AgentDeps, input: AgentDeps): Promise<number> {
  deps.logger.setFile(join(deps.config.workDir, 'logs', 'agent.log'));
  let released: { ok: boolean; message: string | null } = { ok: true, message: null };
  try {
    // A VM sem o Cinema 4D (etapa 6): não há licença a devolver, e nem o `mx1`.
    if (!hasC4d(input.install)) {
      deps.logger.info('an admin shut this machine down: it has no Maxon license to give back');
    } else {
      if (input.releaseLicense === undefined) throw new Error('this agent does not give the license back here');
      deps.logger.info('an admin shut this machine down: giving the Maxon license back');
      await input.releaseLicense();
      deps.logger.info('the Maxon license is back in the account');
    }
  } catch (error) {
    released = { ok: false, message: describe(error).slice(0, 400) };
    deps.logger.error(`could not give the Maxon license back (${released.message})`);
  }
  try {
    if (deps.api.status !== undefined && deps.collectTelemetry !== undefined) {
      const collect = deps.collectTelemetry;
      const send = deps.api.status;
      await retry(async () => send({ telemetry: await collect(), released }), { maxAttempts: 5, isRetryable, backoff: { maxMs: 10_000 } });
    }
  } catch (error) {
    deps.logger.error(`could not tell the server (${describe(error)}); it deletes the VM in a few minutes anyway`);
  } finally {
    deps.logger.setFile(null);
  }
  return EXIT_RELEASED;
}

async function runUntilStopped(deps: AgentDeps): Promise<number> {
  const { config, logger, api, shutdown } = deps;
  await mkdir(join(config.workDir, 'logs'), { recursive: true });
  const unlock = await lockWorkDir(config.workDir, processAlive);
  logger.setFile(join(config.workDir, 'logs', 'agent.log'));
  try {
    const probeScript = join(config.workDir, 'c4d', 'probe.py');
    await mkdir(join(config.workDir, 'c4d'), { recursive: true });
    await writeFile(probeScript, deps.probeScript);
    const prefsRoot = deps.prefsRoot ?? null;
    await tidy({ workDir: config.workDir, prefsRoot, log: (line) => logger.info(line) }).catch((error: unknown) => logger.warn(`could not clean the work folder (${describe(error)})`));
    const free = await freeBytes(config.workDir);
    logger.info(free === null ? 'disk: this system does not say how much is free; scenes download without the check' : `disk: ${formatBytes(free)} free for ${config.workDir}`);

    // A versão do Redshift (13/11/2026): a da VM (`RENDE_REDSHIFT_VERSION`) ou a do Maxon App; o console acerta.
    const redshift = new RedshiftVersion(detectRedshiftVersion(process.env, deps.install.dir));

    const gpuNames = (await deps.gpus()).map((name) => name.slice(0, 255)).slice(0, 64);
    // As pistas (0.8.0): quantas, e com quais GPUs. Configuração errada para o agente aqui.
    const plan = planLanes({ platform: deps.platform, renderLanes: config.renderLanes, gpuGroups: config.gpuGroups, gpuCount: gpuNames.length });
    for (const warning of plan.warnings) logger.warn(warning);
    let hello;
    try {
      hello = await retry(
        () =>
          api.hello({
            os: agentOs(deps.platform),
            hostname: deps.hostname.slice(0, 255) || 'unknown',
            agentVersion: AGENT_VERSION,
            c4dVersion: deps.install.version,
            gpuCount: gpuNames.length,
            gpuNames,
            renderLanes: plan.lanes.length,
            ...(redshift.value === null ? {} : { redshiftVersion: redshift.value }),
            // As receitas que este agente roda (21/12/2026): o Redshift. Sem o C4D (etapa 5), nenhuma.
            recipes: hasC4d(deps.install) ? [{ id: REDSHIFT_RECIPE.id, version: redshift.value }] : [],
          }),
        {
          isRetryable,
          signal: shutdown,
          backoff: { maxMs: 30_000 },
          onRetry: (error, attempt, delay) => {
            if (attempt === 1 || attempt % 10 === 0) logger.warn(`the server does not answer (${describe(error)}); trying again in ${Math.round(delay / 1000)} s`);
          },
        },
      );
    } catch (error) {
      if (shutdown.aborted) return 0;
      if (error instanceof AgentHttpError && error.status === 401) {
        logger.error(`the server refused the machine token: ${error.message}`);
        return EXIT_CONFIG;
      }
      throw error;
    }
    logger.setName(hello.machine.name);
    // O servidor de antes não aceita pistas: uma só, com todas as GPUs (sem `-redshift-gpu`).
    let lanes: readonly LanePlan[] = plan.lanes;
    if (hello.renderLanes < lanes.length) {
      logger.warn(`this server takes ${hello.renderLanes} render lane${hello.renderLanes === 1 ? '' : 's'}, not ${lanes.length}: running one lane with every GPU`);
      lanes = [{ index: 0, gpus: [] }];
    }
    logger.info(
      `hello: ${hasC4d(deps.install) ? `Cinema 4D ${deps.install.version ?? '(version unknown)'}, Redshift ${redshift.value ?? '(version known after the first render)'}` : 'no Cinema 4D (no Redshift)'}, ${gpuNames.length === 0 ? 'no GPU found' : gpuNames.join(', ')}; ${describeLanes(lanes)}; heartbeat ${hello.heartbeatSeconds} s, poll ${hello.pollSeconds} s, lease ${hello.leaseSeconds} s` +
        (hello.liveFrames ? '' : '; this server takes the frames only at the end of each task'),
    );
    if (!hello.machine.enabled) logger.warn('this machine is disabled in the panel: it gets no tasks until an admin turns it on');
    // As receitas do banco nesta máquina (etapa 5): o Blender e o que vier, procuradas agora e a cada 15 min.
    const farm = hello.recipeSync
      ? new FarmRecipes({
          api,
          logger,
          hasC4d: hasC4d(deps.install),
          find: (recipe) =>
            findProgram(recipe, {
              platform: deps.install.platform,
              env: process.env,
              c4d: { commandline: deps.install.commandline, version: deps.install.version },
              redshiftVersion: redshift.value,
            }),
        })
      : null;
    if (farm !== null) await farm.refresh();

    const taskContext: TaskContext = {
      api,
      config,
      install: deps.install,
      arch: deps.arch,
      logger,
      probeScript,
      heartbeatSeconds: hello.heartbeatSeconds,
      shutdown,
      liveFrames: hello.liveFrames,
      noRoom: new NoRoomJobs(),
      prefsRoot,
      recipes: hello.recipes,
      recipeTests: hello.recipeTests,
      farm,
      redshift,
      license: new LicenseGate(deps.assignLicense),
    };
    const probeLane = hello.probeSlot ? new ProbeLane(api, taskContext, hello.pollSeconds) : null;
    const farmStop = new AbortController();
    const farmLoop = farm === null ? Promise.resolve() : farm.loop(AbortSignal.any([shutdown, farmStop.signal]));
    const board = new LaneBoard();
    // O estado da máquina (marco 9), a cada 30 s, até o agente parar ou as pistas acabarem.
    const statusStop = new AbortController();
    const status =
      hello.maintenance && deps.collectTelemetry !== undefined && deps.onRestart !== undefined
        ? statusLoop({
            api,
            collect: deps.collectTelemetry,
            logger,
            logFile: join(config.workDir, 'logs', 'agent.log'),
            workDir: config.workDir,
            prefsRoot,
            signal: AbortSignal.any([shutdown, statusStop.signal]),
            onRestart: deps.onRestart,
            ...(deps.onRelease === undefined ? {} : { onRelease: deps.onRelease }),
          })
        : Promise.resolve();
    try {
      const codes = await Promise.all(
        lanes.map((lane) =>
          renderLane(deps, { ...taskContext, lane: lane.index, gpus: lane.gpus, laneTag: lanes.length > 1 ? `lane ${lane.index}: ` : '' }, hello.pollSeconds, probeLane, board),
        ),
      );
      return codes.find((code) => code !== 0) ?? 0;
    } finally {
      // O probe ao lado termina (ou é devolvido, se o agente está parando) antes de o agente sair.
      if (probeLane !== null) {
        if (probeLane.busy && !shutdown.aborted) logger.info('waiting for the scene being read beside the render');
        probeLane.close();
        await probeLane.done;
      }
      statusStop.abort();
      await status;
      farmStop.abort();
      await farmLoop;
    }
  } finally {
    logger.info('stopped');
    logger.setFile(null);
    await unlock();
  }
}

/**
 * O quadro das pistas (0.8.0): quantas estão pedindo ou rodando tarefa agora, desde quando o agente
 * está sem tarefa (o `--exit-when-idle` vale para o agente inteiro, não para uma pista) e o sinal
 * que faz as outras pistas pararem de pedir (o token recusado, ou o agente ocioso saindo).
 */
export class LaneBoard {
  private active = 0;
  private idleSince = Date.now();
  private readonly stopping = new AbortController();
  readonly signal = this.stopping.signal;

  /** Uma pista vai pedir tarefa. */
  enter(): void {
    this.active += 1;
  }

  /** A pista pediu e não veio nada (`false`), ou terminou a tarefa (`true`). */
  leave(hadTask: boolean): void {
    this.active = Math.max(0, this.active - 1);
    if (hadTask) this.idleSince = Date.now();
  }

  /** Há quanto tempo NENHUMA pista tem tarefa (ms); `null`: alguma está pedindo ou rodando. */
  idleMs(): number | null {
    return this.active === 0 ? Date.now() - this.idleSince : null;
  }

  stop(): void {
    this.stopping.abort();
  }
}

/** UMA PISTA DO LADO DE RENDER: pede tarefa (probe ou render) com a pista dela e roda, até o agente parar. */
async function renderLane(deps: AgentDeps, taskContext: TaskContext, pollSeconds: number, probeLane: ProbeLane | null, board: LaneBoard): Promise<number> {
  const { logger, api, shutdown } = deps;
  const lane = taskContext.lane ?? 0;
  const tag = taskContext.laneTag ?? '';
  const halt = AbortSignal.any([shutdown, board.signal]);
  let claimFailures = 0;
  while (!halt.aborted) {
    // Sem licença da Maxon (15/12/2026): não pede nada até a pausa acabar.
    const licenseWait = taskContext.license?.waitMs() ?? 0;
    if (licenseWait > 0) {
      await sleep(Math.min(licenseWait, pollSeconds * 1000), halt);
      continue;
    }
    // O teste de receita (21/12/2026, etapa 4): a pista 0 pergunta antes de pedir tarefa, entre uma e outra.
    if (lane === 0 && taskContext.recipeTests === true && api.testClaim !== undefined) {
      const test = await api.testClaim().catch((error: unknown) => {
        if (claimFailures === 0) logger.warn(`${tag}could not ask for a recipe test (${describe(error)})`);
        return null;
      });
      if (test !== null) {
        board.enter();
        let ended;
        try {
          ended = await runRecipeTest(test, taskContext);
        } finally {
          board.leave(true);
        }
        if (ended === 'unauthorized') {
          board.stop();
          return EXIT_CONFIG;
        }
        continue;
      }
    }
    let task: ClaimedTask | null;
    board.enter();
    try {
      task = await api.claim('render', lane, taskContext.noRoom?.list() ?? [], claimWants(taskContext), taskContext.redshift?.value);
      if (claimFailures > 0) logger.info(`${tag}the server answers again`);
      claimFailures = 0;
    } catch (error) {
      board.leave(false);
      if (error instanceof AgentHttpError && error.status === 401) {
        logger.error(`the server refused the machine token: ${error.message}`);
        board.stop();
        return EXIT_CONFIG;
      }
      claimFailures += 1;
      const delay = backoffDelay(claimFailures, { maxMs: 60_000 });
      if (claimFailures === 1 || claimFailures % 10 === 0) logger.warn(`${tag}could not ask for a task (${describe(error)}); trying again in ${Math.round(delay / 1000)} s`);
      await sleep(delay, halt);
      continue;
    }
    if (task === null) {
      board.leave(false);
      const idle = board.idleMs();
      if (deps.exitWhenIdleSeconds !== null && idle !== null && idle >= deps.exitWhenIdleSeconds * 1000 && probeLane?.busy !== true) {
        logger.info(`no task for ${deps.exitWhenIdleSeconds} s; exiting`);
        board.stop();
        return 0;
      }
      await sleep(pollSeconds * 1000, halt);
      continue;
    }
    // Enquanto renderiza, o lado de probe lê cenas ao lado.
    if (task.kind === 'RENDER') probeLane?.setRendering(true);
    let end;
    try {
      end = await runTask(task, taskContext);
    } finally {
      if (task.kind === 'RENDER') probeLane?.setRendering(false);
      board.leave(true);
    }
    if (end === 'unauthorized') {
      board.stop();
      return EXIT_CONFIG;
    }
  }
  return 0;
}
