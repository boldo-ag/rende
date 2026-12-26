/**
 * A CONFIGURAÇÃO DO AGENTE — de onde ela vem e o que vale quando ninguém diz nada.
 *
 * Três camadas, e a de cima vence: as variáveis de ambiente (`RENDE_*`), o arquivo JSON (`--config
 * caminho`, ou `rende-agent.json` ao lado do executável) e os padrões de cada sistema. Com `--dev`
 * (o `npm run agent:dev`), os padrões viram os do Mac de quem desenvolve: o painel local
 * (`http://localhost:3005`), cena `file:` liberada e uma pasta de trabalho separada da de produção
 * (`…/agent-dev`). Em `--dev`, o servidor tem que ser desta máquina.
 *
 *   campo               variável                     padrão
 *   serverUrl           RENDE_SERVER_URL             obrigatório (dev: http://localhost:3005)
 *   (o token)           RENDE_AGENT_TOKEN            —
 *   tokenFile           RENDE_TOKEN_FILE             — (um dos dois é obrigatório)
 *   workDir             RENDE_WORK_DIR               por sistema (`defaultWorkDir`)
 *   c4dDir              RENDE_C4D_DIR                achado sozinho (`c4d.ts`)
 *   allowLocalScenes    RENDE_ALLOW_LOCAL_SCENES     false (dev: true)
 *   noProgressMinutes   RENDE_NO_PROGRESS_MINUTES    45 (o piso: o primeiro frame do bloco tem 2 h, e
 *                                                    os outros acompanham o frame mais lento; o
 *                                                    percentual andando conta como vida, `task.ts`)
 *   renderLanes         RENDE_RENDER_LANES           1 (com gpuGroups: quantos grupos)
 *   gpuGroups           RENDE_GPU_GROUPS             nenhum (as GPUs divididas por igual entre as pistas)
 *   redshiftLog         RENDE_REDSHIFT_LOG           Info (Debug: para medir onde o frame vai)
 *
 * AS PISTAS (0.8.0, `lanes.ts`): `renderLanes: 2` roda dois `Commandline` ao mesmo tempo, cada um
 * com metade das GPUs (`-redshift-gpu i`), para um usar a CPU enquanto o outro usa as GPUs.
 * `gpuGroups` diz os grupos à mão (`[[0,1],[2,3]]`; no ambiente também `0,1;2,3`): cada grupo é uma
 * pista, e nenhuma GPU fica em duas.
 * O TOKEN nunca vem da linha de comando (ficaria no histórico do shell e no `ps` de quem estiver na
 * máquina) nem do JSON (que circula, vai para backup, é copiado de torre em torre): só de
 * `RENDE_AGENT_TOKEN` ou de um `tokenFile` com o token sozinho — que, no macOS e no Linux, só o
 * dono pode ler (`chmod 600`). O token não é impresso: `describeConfig` diz só de onde ele veio.
 *
 * `http://` só para um servidor desta máquina: em qualquer outro lugar o token iria em texto puro.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { posix, win32 } from 'node:path';

import { z } from 'zod';

import { MACHINE_TOKEN_PATTERN, MAX_RENDER_LANES } from '../src/lib/agent/protocol';

/** Os sistemas em que o agente roda. */
export type Platform = 'darwin' | 'win32' | 'linux';

export function asPlatform(value: string): Platform {
  if (value === 'darwin' || value === 'win32' || value === 'linux') return value;
  throw new ConfigError(`The Rende agent runs on macOS, Windows and Linux, not on "${value}".`);
}

/** O módulo `path` do sistema dado (as regras são testadas com os três, em qualquer máquina). */
export function pathFor(platform: Platform): typeof posix {
  return platform === 'win32' ? win32 : posix;
}

/** Um problema de configuração: a frase é para quem instala o agente. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

// ─────────────────────────────── A linha de comando ───────────────────────────────

export interface CliOptions {
  readonly command: 'run' | 'check' | 'version' | 'licenses' | 'help';
  readonly configPath: string | null;
  readonly dev: boolean;
  /** Sai depois de N segundos sem tarefa (para teste). `null`: nunca. */
  readonly exitWhenIdleSeconds: number | null;
}

export const USAGE = `Usage: rende-agent [options]

  --config <file>        read the settings from this JSON file
                         (default: rende-agent.json next to the executable)
  --check                show the settings and the Cinema 4D it found, then exit
  --dev                  development: local panel, local scenes, a separate work folder
  --exit-when-idle <s>   exit after this many seconds without a task (for tests)
  --version              print the version and exit
  --licenses             print the licenses of the software inside it, and exit
  --help                 print this help and exit

The machine token comes from RENDE_AGENT_TOKEN or from tokenFile (a file with only the token),
never from the command line.`;

export function parseArgs(argv: readonly string[]): CliOptions {
  let command: CliOptions['command'] = 'run';
  let configPath: string | null = null;
  let dev = false;
  let exitWhenIdleSeconds: number | null = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    const value = (): string => {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) throw new ConfigError(`${arg} needs a value.`);
      i += 1;
      return next;
    };
    if (arg === '--token' || arg.startsWith('--token=')) {
      throw new ConfigError('The token never goes on the command line (it would end up in the shell history and in ps). Use RENDE_AGENT_TOKEN or tokenFile.');
    }
    if (arg === '--config') configPath = value();
    else if (arg === '--dev') dev = true;
    else if (arg === '--check') command = 'check';
    else if (arg === '--version' || arg === '-v') command = 'version';
    else if (arg === '--licenses') command = 'licenses';
    else if (arg === '--help' || arg === '-h') command = 'help';
    else if (arg === '--exit-when-idle') {
      const raw = value();
      const seconds = Number(raw);
      if (!Number.isFinite(seconds) || seconds < 0) throw new ConfigError(`--exit-when-idle needs a number of seconds; got "${raw}".`);
      exitWhenIdleSeconds = seconds;
    } else throw new ConfigError(`Unknown option "${arg}".\n\n${USAGE}`);
  }
  return { command, configPath, dev, exitWhenIdleSeconds };
}

// ─────────────────────────────── O arquivo JSON ───────────────────────────────

const FileConfig = z.strictObject({
  serverUrl: z.string().trim().min(1).optional(),
  tokenFile: z.string().trim().min(1).optional(),
  workDir: z.string().trim().min(1).optional(),
  c4dDir: z.string().trim().min(1).nullable().optional(),
  allowLocalScenes: z.boolean().optional(),
  noProgressMinutes: z.number().positive().max(24 * 60).optional(),
  renderLanes: z.number().int().min(1).max(MAX_RENDER_LANES).optional(),
  gpuGroups: z
    .array(z.array(z.number().int().min(0).max(63)).min(1))
    .min(1)
    .max(MAX_RENDER_LANES)
    .nullable()
    .optional(),
  redshiftLog: z.enum(['Info', 'Debug']).optional(),
});
type FileConfig = z.infer<typeof FileConfig>;

/** O nível do log do Redshift no `Commandline` (`-redshift-log-console`). `Debug` traz os tempos de cada fase do frame. */
export const REDSHIFT_LOG_LEVELS = ['Info', 'Debug'] as const;
export type RedshiftLog = (typeof REDSHIFT_LOG_LEVELS)[number];

const FILE_KEYS = Object.keys(FileConfig.shape).join(', ');

function readConfigFile(path: string): FileConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new ConfigError(`Could not read the config file ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (typeof raw === 'object' && raw !== null && 'token' in raw) {
    throw new ConfigError(`Do not put the token in the config file (${path}): use tokenFile, a file with only the token, or RENDE_AGENT_TOKEN.`);
  }
  const parsed = FileConfig.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? `"${issue.path.join('.')}"` : 'the file';
    throw new ConfigError(`The config file ${path} is not valid: ${where}: ${issue?.message ?? 'invalid'}. The fields are: ${FILE_KEYS}.`);
  }
  return parsed.data;
}

// ─────────────────────────────── Os padrões ───────────────────────────────

/** A pasta de trabalho de cada sistema (cache das cenas, saídas, logs, o probe.py). */
export function defaultWorkDir(platform: Platform, env: Readonly<Record<string, string | undefined>>, home: string, dev = false): string {
  const suffix = dev ? '-dev' : '';
  if (platform === 'darwin') return posix.join(home, 'Library', 'Application Support', 'Rende', `agent${suffix}`);
  if (platform === 'win32') return win32.join(env['ProgramData'] ?? 'C:\\ProgramData', 'Rende', `agent${suffix}`);
  return posix.join(home, '.local', 'share', `rende-agent${suffix}`);
}

export const DEFAULT_NO_PROGRESS_MINUTES = 45;

/**
 * Os grupos de GPU do ambiente: `[[0,1],[2,3]]` (o JSON do arquivo) ou `0,1;2,3` (mais fácil de
 * digitar). Cada grupo é uma pista; as GPUs são os números do `nvidia-smi` (de 0).
 */
export function parseGpuGroups(raw: string, where: string): number[][] {
  const text = raw.trim();
  let groups: unknown;
  if (text.startsWith('[')) {
    try {
      groups = JSON.parse(text);
    } catch {
      throw new ConfigError(`${where} is not valid: write it like [[0,1],[2,3]] or 0,1;2,3; got "${raw}".`);
    }
  } else {
    groups = text.split(';').map((group) => group.split(',').map((gpu) => (gpu.trim() === '' ? Number.NaN : Number(gpu.trim()))));
  }
  const parsed = FileConfig.shape.gpuGroups.safeParse(groups);
  if (!parsed.success || parsed.data === null || parsed.data === undefined) {
    throw new ConfigError(`${where} is not valid: write it like [[0,1],[2,3]] or 0,1;2,3 (GPU numbers from 0); got "${raw}".`);
  }
  return parsed.data;
}

/** Os grupos conferidos: nenhuma GPU em duas pistas (as duas brigariam pela mesma placa). */
function checkGpuGroups(groups: readonly (readonly number[])[]): void {
  const seen = new Set<number>();
  for (const group of groups) {
    for (const gpu of group) {
      if (seen.has(gpu)) throw new ConfigError(`gpuGroups puts GPU ${gpu} in two lanes; each GPU goes in one lane only.`);
      seen.add(gpu);
    }
  }
}
export const DEV_SERVER_URL = 'http://localhost:3005';

// ─────────────────────────────── A configuração final ───────────────────────────────

export interface AgentConfig {
  readonly serverUrl: string;
  /** NUNCA impresso. */
  readonly token: string;
  /** De onde o token veio (`RENDE_AGENT_TOKEN` ou `tokenFile /caminho`): isso pode ser impresso. */
  readonly tokenSource: string;
  readonly workDir: string;
  /** `null`: achar sozinho. */
  readonly c4dDir: string | null;
  readonly allowLocalScenes: boolean;
  readonly noProgressMinutes: number;
  /** Quantas pistas de render (0.8.0): cada uma um `Commandline` com a parte dela das GPUs. */
  readonly renderLanes: number;
  /** Os grupos de GPU de cada pista, à mão. `null`: as GPUs achadas, divididas por igual (`lanes.ts`). */
  readonly gpuGroups: readonly (readonly number[])[] | null;
  /** O `-redshift-log-console` do render: `Info`, ou `Debug` para medir as fases do frame. */
  readonly redshiftLog: RedshiftLog;
  readonly configFile: string | null;
  readonly dev: boolean;
}

export interface ConfigSources {
  readonly cli: CliOptions;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: Platform;
  readonly home: string;
  readonly cwd: string;
  /** O executável: o `rende-agent.json` padrão mora ao lado dele. */
  readonly executablePath: string;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** O agente roda pelo `bun` (dev, `npm run agent:dev`), e não compilado? */
export function runningFromSource(executablePath: string): boolean {
  return /^bun(\.exe)?$/iu.test(executablePath.split(/[\\/]/u).pop() ?? '');
}

function envValue(env: ConfigSources['env'], name: string): string | undefined {
  const value = env[name]?.trim();
  return value === undefined || value === '' ? undefined : value;
}

function parseBoolean(name: string, raw: string): boolean {
  if (/^(1|true|yes|on)$/iu.test(raw)) return true;
  if (/^(0|false|no|off)$/iu.test(raw)) return false;
  throw new ConfigError(`${name} must be true or false; got "${raw}".`);
}

/** Um caminho do arquivo é relativo à pasta do arquivo; um do ambiente, à pasta atual. `~/` é a casa. */
function resolvePath(platform: Platform, value: string, base: string, home: string): string {
  const path = pathFor(platform);
  const expanded = value === '~' ? home : /^~[\\/]/u.test(value) ? path.join(home, value.slice(2)) : value;
  return path.resolve(base, expanded);
}

/** `http(s)://host[:porta]`, sem barra no fim; `http://` só para esta máquina. */
export function normalizeServerUrl(raw: string, dev: boolean): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError(`serverUrl is not a valid address: "${raw}".`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new ConfigError(`serverUrl must start with https:// (or http:// for this machine); got "${raw}".`);
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    throw new ConfigError('serverUrl takes only the address of the panel, like https://rende.example.com.');
  }
  const local = LOOPBACK.has(url.hostname.toLowerCase());
  if (url.protocol === 'http:' && !local) {
    throw new ConfigError(`serverUrl must use https:// for a server that is not on this machine: the token would travel in clear text (${url.origin}).`);
  }
  if (dev && !local) throw new ConfigError(`--dev only talks to a panel on this machine (localhost); serverUrl is ${url.origin}.`);
  return `${url.origin}${url.pathname.replace(/\/+$/u, '')}`;
}

/** O token, do ambiente ou do `tokenFile`. A frase do erro nunca traz o token. */
function readToken(sources: ConfigSources, tokenFile: string | undefined): { token: string; source: string } {
  const fromEnv = envValue(sources.env, 'RENDE_AGENT_TOKEN');
  let token: string;
  let source: string;
  if (fromEnv !== undefined) {
    token = fromEnv;
    source = 'RENDE_AGENT_TOKEN';
  } else if (tokenFile !== undefined) {
    let mode: number;
    try {
      mode = statSync(tokenFile).mode;
      token = readFileSync(tokenFile, 'utf8').trim();
    } catch (error) {
      throw new ConfigError(`Could not read the tokenFile ${tokenFile}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (sources.platform !== 'win32' && (mode & 0o077) !== 0) {
      throw new ConfigError(`The tokenFile ${tokenFile} can be read by other users of this machine. Run: chmod 600 "${tokenFile}"`);
    }
    source = `tokenFile ${tokenFile}`;
  } else {
    throw new ConfigError('The machine token is missing: set RENDE_AGENT_TOKEN, or tokenFile (RENDE_TOKEN_FILE) with a file that has only the token. Machines → Add machine (or New token) shows it once.');
  }
  if (!MACHINE_TOKEN_PATTERN.test(token)) {
    throw new ConfigError(`The token from ${source} is not a Rende machine token (they start with rende_m_ and have 51 characters).`);
  }
  return { token, source };
}

/** Junta as três camadas e confere tudo. Lança `ConfigError` com a frase para quem instala. */
export function loadConfig(sources: ConfigSources): AgentConfig {
  const { cli, env, platform, home, cwd } = sources;
  const path = pathFor(platform);

  let configFile: string | null = null;
  if (cli.configPath !== null) {
    configFile = path.resolve(cwd, cli.configPath);
    if (!existsSync(configFile)) throw new ConfigError(`The config file ${configFile} does not exist.`);
  } else if (!runningFromSource(sources.executablePath)) {
    const beside = path.join(path.dirname(sources.executablePath), 'rende-agent.json');
    if (existsSync(beside)) configFile = beside;
  }
  const file: FileConfig = configFile === null ? {} : readConfigFile(configFile);
  const fileBase = configFile === null ? cwd : path.dirname(configFile);

  const rawServer = envValue(env, 'RENDE_SERVER_URL') ?? file.serverUrl ?? (cli.dev ? DEV_SERVER_URL : undefined);
  if (rawServer === undefined) throw new ConfigError('serverUrl is missing: set RENDE_SERVER_URL, or serverUrl in rende-agent.json (https://rende.example.com).');
  const serverUrl = normalizeServerUrl(rawServer, cli.dev);

  const tokenFileEnv = envValue(env, 'RENDE_TOKEN_FILE');
  const tokenFile = tokenFileEnv !== undefined ? resolvePath(platform, tokenFileEnv, cwd, home) : file.tokenFile !== undefined ? resolvePath(platform, file.tokenFile, fileBase, home) : undefined;
  const { token, source } = readToken(sources, tokenFile);

  const workDirEnv = envValue(env, 'RENDE_WORK_DIR');
  const workDir =
    workDirEnv !== undefined
      ? resolvePath(platform, workDirEnv, cwd, home)
      : file.workDir !== undefined
        ? resolvePath(platform, file.workDir, fileBase, home)
        : defaultWorkDir(platform, env, home, cli.dev);

  const c4dEnv = envValue(env, 'RENDE_C4D_DIR');
  const c4dDir = c4dEnv !== undefined ? resolvePath(platform, c4dEnv, cwd, home) : typeof file.c4dDir === 'string' ? resolvePath(platform, file.c4dDir, fileBase, home) : null;

  const localEnv = envValue(env, 'RENDE_ALLOW_LOCAL_SCENES');
  const allowLocalScenes = localEnv !== undefined ? parseBoolean('RENDE_ALLOW_LOCAL_SCENES', localEnv) : (file.allowLocalScenes ?? cli.dev);

  const minutesEnv = envValue(env, 'RENDE_NO_PROGRESS_MINUTES');
  let noProgressMinutes = file.noProgressMinutes ?? DEFAULT_NO_PROGRESS_MINUTES;
  if (minutesEnv !== undefined) {
    noProgressMinutes = Number(minutesEnv);
    if (!Number.isFinite(noProgressMinutes) || noProgressMinutes <= 0 || noProgressMinutes > 24 * 60) {
      throw new ConfigError(`RENDE_NO_PROGRESS_MINUTES must be a number of minutes from 1 to 1440; got "${minutesEnv}".`);
    }
  }

  const groupsEnv = envValue(env, 'RENDE_GPU_GROUPS');
  const gpuGroups = groupsEnv !== undefined ? parseGpuGroups(groupsEnv, 'RENDE_GPU_GROUPS') : (file.gpuGroups ?? null);
  if (gpuGroups !== null) checkGpuGroups(gpuGroups);

  const lanesEnv = envValue(env, 'RENDE_RENDER_LANES');
  let renderLanes = file.renderLanes ?? gpuGroups?.length ?? 1;
  if (lanesEnv !== undefined) {
    renderLanes = Number(lanesEnv);
    if (!Number.isInteger(renderLanes) || renderLanes < 1 || renderLanes > MAX_RENDER_LANES) {
      throw new ConfigError(`RENDE_RENDER_LANES must be a whole number from 1 to ${MAX_RENDER_LANES}; got "${lanesEnv}".`);
    }
  }
  if (gpuGroups !== null && gpuGroups.length !== renderLanes) {
    throw new ConfigError(`renderLanes is ${renderLanes}, but gpuGroups has ${gpuGroups.length} group${gpuGroups.length === 1 ? '' : 's'}: each group is one lane. Set one of them, or make them match.`);
  }

  const logEnv = envValue(env, 'RENDE_REDSHIFT_LOG');
  let redshiftLog: RedshiftLog = file.redshiftLog ?? 'Info';
  if (logEnv !== undefined) {
    const level = REDSHIFT_LOG_LEVELS.find((name) => name.toLowerCase() === logEnv.toLowerCase());
    if (level === undefined) throw new ConfigError(`RENDE_REDSHIFT_LOG must be Info or Debug; got "${logEnv}".`);
    redshiftLog = level;
  }

  return { serverUrl, token, tokenSource: source, workDir, c4dDir, allowLocalScenes, noProgressMinutes, renderLanes, gpuGroups, redshiftLog, configFile, dev: cli.dev };
}

/** A configuração para o log e o `--check`: tudo, menos o token (só de onde ele veio). */
export function describeConfig(config: AgentConfig): string[] {
  return [
    `server        ${config.serverUrl}`,
    `token         from ${config.tokenSource}`,
    `work folder   ${config.workDir}`,
    `config file   ${config.configFile ?? '(none)'}`,
    `local scenes  ${config.allowLocalScenes ? 'allowed (file:)' : 'off'}`,
    `no progress   ${config.noProgressMinutes} min`,
    `render lanes  ${config.renderLanes}${config.gpuGroups === null ? (config.renderLanes > 1 ? ' (the GPUs split evenly)' : '') : ` (GPUs ${config.gpuGroups.map((group) => group.join(',')).join(' | ')})`}`,
    `redshift log  ${config.redshiftLog}${config.redshiftLog === 'Debug' ? ' (profiling: the time of each phase of each frame)' : ''}`,
    ...(config.dev ? ['mode          development (--dev)'] : []),
  ];
}
