/**
 * O AGENTE DE RENDER DO RENDE — o programa que roda em cada máquina de render (torre, VM da nuvem,
 * Mac). Ele fala com a fila (`/api/agent/*`), pega uma tarefa, roda o Cinema 4D e avisa o resultado.
 * TypeScript compilado com o Bun num executável só, para macOS, Windows e Linux
 * (`npm run agent:build`); em dev, direto do código (`npm run agent:dev`).
 *
 *   rende-agent [--config rende-agent.json]      roda
 *   rende-agent --check                           mostra a configuração e o C4D achado, e sai
 *   rende-agent --version
 *   rende-agent --licenses                        as licenças do que vai dentro dele
 *
 * O token vem de `RENDE_AGENT_TOKEN` ou de `tokenFile`, nunca da linha de comando
 * (`config.ts`). Ctrl-C (ou SIGTERM) mata o C4D e devolve a tarefa para a fila; o segundo sai na
 * hora.
 *
 * Este é o único arquivo do agente que usa algo só do Bun: o `probe.py` embutido como texto. O
 * resto é Node puro, e os testes (Vitest, Node) importam os módulos direto.
 */

import { hostname, homedir } from 'node:os';

import probeScript from '../c4d/probe.py' with { type: 'text' };
import { MAXON_LICENSE } from '../src/lib/cloud/setup-script';

import { EXIT_CONFIG, runAgent } from './agent';
import { maxonPrefsRoot } from './disk';
import { assignMaxonLicense, releaseMaxonLicense, restartCommand, restartComputer } from './maintenance';
import { createTelemetry } from './telemetry';
import { canSelfUpdate, removeOldExecutable, selfUpdate } from './update';
import { createApi } from './api';
import { describeLaunch, findC4d, hasC4d, noC4d, probeLaunch, renderLaunch } from './c4d';
import { asPlatform, ConfigError, describeConfig, loadConfig, parseArgs, USAGE } from './config';
import { describeLanes, planLanes } from './lanes';
import { createLogger, describe } from './logger';
import { killTreeNow, runningPids } from './process';
import { detectGpus } from './system';
import { AGENT_NAME, AGENT_VERSION } from './version';

const logger = createLogger();

function print(text: string): void {
  process.stdout.write(`${text}\n`);
}

/** Na saída do agente, por qualquer caminho: nenhum C4D fica para trás. */
function killEverything(): void {
  for (const pid of runningPids) killTreeNow(pid);
}

/** Só o agente compilado tem os avisos: em dev, o arquivo não existe (ou é o da última compilação). */
async function licenses(): Promise<string> {
  try {
    return (await import('../dist/agent/THIRD-PARTY-NOTICES.txt', { with: { type: 'text' } })).default;
  } catch {
    return 'This agent runs from the source code. Build it (npm run agent:build) to get the licenses of the software inside it.';
  }
}

async function main(): Promise<number> {
  const cli = parseArgs(process.argv.slice(2));
  if (cli.command === 'help') {
    print(USAGE);
    return 0;
  }
  if (cli.command === 'licenses') {
    // São centenas de KB: num cano (`| less`), a saída do processo cortava o texto em 64 KB. Espera escrever tudo.
    const text = await licenses();
    await new Promise((done) => process.stdout.write(`${text}\n`, done));
    return 0;
  }
  const platform = asPlatform(process.platform);
  if (cli.command === 'version') {
    print(`${AGENT_NAME} ${AGENT_VERSION} (${platform}-${process.arch}, bun ${process.versions['bun'] ?? 'not running on bun'})`);
    return 0;
  }

  const config = loadConfig({ cli, env: process.env, platform, home: homedir(), cwd: process.cwd(), executablePath: process.execPath });
  // O token não segue para processo nenhum que o agente lança (o C4D, o nvidia-smi…).
  delete process.env['RENDE_AGENT_TOKEN'];

  const search = findC4d(platform, process.env, config.c4dDir);
  // Sem o C4D (etapa 5, 21/12/2026): o agente liga assim mesmo e roda só as receitas que achar (o Blender). O
  // `c4dDir` que alguém configurou e não existe segue sendo erro: aí é engano, não escolha.
  if (search.install === null && config.c4dDir !== null) throw new ConfigError(`Cinema 4D was not found at ${config.c4dDir}. Install Cinema 4D 2026, or fix c4dDir (RENDE_C4D_DIR).`);
  const install = search.install ?? noC4d(platform);
  if (search.install === null) logger.warn(`Cinema 4D was not found in ${search.searched.join(', ')}: this machine renders only the other renderers it finds (like Blender), not Redshift`);
  if (search.warning !== null) logger.warn(search.warning);

  if (cli.command === 'check') {
    print(`${AGENT_NAME} ${AGENT_VERSION} (${platform}-${process.arch})`);
    for (const line of describeConfig(config)) print(`  ${line}`);
    if (!hasC4d(install)) {
      print('  cinema 4d     (not found: only the renderers of the farm recipes it finds)');
      return 0;
    }
    print(`  cinema 4d     ${install.version ?? '(version unknown)'} at ${install.dir}`);
    print(`  commandline   ${install.commandline}`);
    print(`  c4dpy         ${install.c4dpy}`);
    const gpus = await detectGpus(platform);
    print(`  gpus          ${gpus.length === 0 ? '(none found)' : gpus.join(', ')}`);
    const plan = planLanes({ platform, renderLanes: config.renderLanes, gpuGroups: config.gpuGroups, gpuCount: gpus.length });
    print(`  lanes         ${describeLanes(plan.lanes)}`);
    for (const warning of plan.warnings) print(`  warning       ${warning}`);
    for (const lane of plan.lanes) {
      print('');
      print(`  A render task${plan.lanes.length === 1 ? '' : ` on lane ${lane.index}`} runs:`);
      const target = { scene: '<scene.c4d>', start: 1, end: 10, step: 1, take: null, outDir: '<workDir>/out/job-N', base: '<scene>', gpus: lane.gpus, redshiftLog: config.redshiftLog };
      print(`    ${describeLaunch(renderLaunch(install, target, process.arch))}`);
    }
    print('');
    print('  The scene probe runs:');
    print(`    ${describeLaunch(probeLaunch(install, { script: '<workDir>/c4d/probe.py', scene: '<scene.c4d>', out: '<probe.json>', thumb: '<preview.jpg>' }, process.arch))}`);
    return 0;
  }

  const shutdown = new AbortController();
  let exitCode = 0;
  let signals = 0;
  const onSignal = (signal: NodeJS.Signals): void => {
    signals += 1;
    if (signals > 1) {
      logger.warn(`got ${signal} again: quitting now`);
      killEverything();
      process.exit(signal === 'SIGINT' ? 130 : 143);
    }
    exitCode = signal === 'SIGINT' ? 130 : 143;
    logger.warn(`got ${signal}: stopping (press Ctrl-C again to quit right away)`);
    shutdown.abort(signal);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  if (platform === 'win32') process.on('SIGBREAK', onSignal);
  process.on('exit', killEverything);

  logger.info(`${AGENT_NAME} ${AGENT_VERSION} starting (${platform}-${process.arch})`);
  for (const line of describeConfig(config)) logger.info(`  ${line}`);
  logger.info(hasC4d(install) ? `  cinema 4d     ${install.version ?? '(version unknown)'} at ${install.dir}` : '  cinema 4d     (none: only the renderers of the farm recipes it finds)');

  // "Update agent" (marco 8): o servidor avisa pela API; o agente para e se troca (`update.ts`).
  const userAgent = `${AGENT_NAME}/${AGENT_VERSION} (${platform}-${process.arch})`;
  const update = new AbortController();
  // "Restart machine" (marco 9): só onde o agente sabe reiniciar o computador.
  const restart = new AbortController();
  // "Shut down" da nuvem (marco 11): só no Linux, onde o agente devolve a licença da Maxon.
  const release = new AbortController();
  const restarts = restartCommand(platform) !== null && canSelfUpdate(platform, process.execPath);
  const selfUpdating = canSelfUpdate(platform, process.execPath);
  if (selfUpdating && (await removeOldExecutable(process.execPath))) logger.info('removed the agent of before the last update');
  let warnedNoUpdate = false;
  let warnedNoRestart = false;
  const api = createApi({
    serverUrl: config.serverUrl,
    token: config.token,
    userAgent,
    onUpdate: () => {
      if (selfUpdating) {
        if (!update.signal.aborted) logger.warn('an admin asked to update this agent: stopping now to update');
        update.abort();
      } else if (!warnedNoUpdate) {
        warnedNoUpdate = true;
        logger.warn('an admin asked to update this agent, but it does not update itself here: update it by hand');
      }
    },
  });
  const code = await runAgent({
    config,
    install,
    api,
    logger,
    platform,
    arch: process.arch,
    hostname: hostname(),
    probeScript,
    gpus: () => detectGpus(platform),
    shutdown: shutdown.signal,
    exitWhenIdleSeconds: cli.exitWhenIdleSeconds,
    prefsRoot: maxonPrefsRoot(platform, process.env, homedir()),
    update: update.signal,
    selfUpdate: () => selfUpdate({ serverUrl: config.serverUrl, token: config.token, platform, execPath: process.execPath, userAgent }),
    restart: restart.signal,
    onRestart: () => {
      if (restarts) {
        if (!restart.signal.aborted) logger.warn('an admin asked to restart this machine: stopping now to restart');
        restart.abort();
      } else if (!warnedNoRestart) {
        warnedNoRestart = true;
        logger.warn('an admin asked to restart this machine, but this agent does not restart the computer here');
      }
    },
    restartComputer: () => restartComputer(platform),
    release: release.signal,
    onRelease: () => {
      if (platform !== 'linux') return;
      if (!release.signal.aborted) logger.warn('an admin shut this cloud machine down: stopping now');
      release.abort();
    },
    releaseLicense: () => releaseMaxonLicense(platform, MAXON_LICENSE),
    assignLicense: () => assignMaxonLicense(platform, MAXON_LICENSE),
    collectTelemetry: createTelemetry({ platform, workDir: config.workDir }),
  });
  return code !== 0 ? code : exitCode;
}

main()
  .then((code) => {
    killEverything();
    process.exit(code);
  })
  .catch((error: unknown) => {
    killEverything();
    if (error instanceof ConfigError) {
      logger.error(error.message);
      process.exit(EXIT_CONFIG);
    }
    logger.error(`the agent crashed: ${error instanceof Error ? (error.stack ?? error.message) : describe(error)}`);
    process.exit(1);
  });
