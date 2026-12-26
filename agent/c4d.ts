/**
 * O CINEMA 4D DA MÁQUINA — onde ele está, que versão é, e a linha de comando de cada sistema.
 *
 * ACHAR: sem `c4dDir` na configuração, o agente procura a pasta do C4D 2026 mais nova:
 *   macOS    /Applications/Maxon Cinema 4D 2026/          (Commandline.app, c4dpy.app)
 *   Windows  %ProgramFiles%\Maxon Cinema 4D 2026\         (Commandline.exe, c4dpy.exe)
 *   Linux    /opt/maxon/cinema4dr2026.400/bin/            (Commandline, c4dpy, setup_c4d_env)
 * Sem nenhum 2026, fica com o mais novo que achar, e avisa. A versão sai de `resource/build.txt`
 * (`2026_4_0_…` → `2026.4`), e, sem ele, do nome da pasta.
 *
 * RODAR (a especificação, notas internas):
 *   - SEMPRE com `g_licenseModel=LICENSEMODEL::MAXONAPP` no ambiente: sem isso o `c4dpy` pergunta o
 *     tipo de licença no terminal e fica parado;
 *   - macOS: no Apple Silicon, por `/usr/bin/arch -arm64` (o binário é universal, e um pai rodando
 *     no Rosetta faria o C4D nascer x86_64, sem o Metal do Redshift); e SEM `-noopengl`, que no Mac impede o Metal de subir;
 *   - Windows: `-noopengl`;
 *   - Linux: `-noopengl`, pelo `bash`, com o `setup_c4d_env` carregado antes e `LC_ALL=en_US.UTF-8`.
 *     Os argumentos passam por `"$@"`, sem montar texto de shell.
 *
 * AS PISTAS (0.8.0, `lanes.ts`): cada pista passa as GPUs dela com um `-redshift-gpu <i>` por GPU,
 * depois do `-take` e antes do `-oimage`. Sem GPUs (uma
 * pista só, ou o Mac): nenhum, e o Redshift usa as da preferência dele. O nível do log do Redshift
 * (`-redshift-log-console`) é `Info`, ou `Debug` para medir as fases de cada frame (`timings.ts`).
 *
 * Tudo aqui é puro, com o sistema como parâmetro: o teste confere as três linhas em qualquer máquina.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';

import type { Recipe } from '../src/lib/recipes/schema';

import { pathFor, type Platform } from './config';
import { fill, REDSHIFT_RECIPE } from './recipe';

/** A versão "da casa": todas as máquinas da farm estão no C4D 2026. */
export const PREFERRED_C4D_MAJOR = 2026;

/** A variável que faz o C4D usar a licença do Maxon App sem perguntar nada. */
export const LICENSE_ENV = Object.freeze({ g_licenseModel: 'LICENSEMODEL::MAXONAPP' });

export interface C4dInstall {
  readonly platform: Platform;
  /** A pasta da instalação (`c4dDir`). */
  readonly dir: string;
  /** Onde moram os executáveis e o `resource/` (no Linux, `<dir>/bin`). */
  readonly binDir: string;
  readonly commandline: string;
  readonly c4dpy: string;
  /** `2026.4`; `null` quando nem o `build.txt` nem o nome da pasta dizem. */
  readonly version: string | null;
  /** A máquina não tem C4D (etapa 5): o agente roda só as receitas que achar, como o Blender. */
  readonly missing?: true;
}

/** A "instalação" de uma máquina sem C4D (etapa 5): os caminhos vazios, e o agente sem o Redshift. */
export function noC4d(platform: Platform): C4dInstall {
  return { platform, dir: '', binDir: '', commandline: '', c4dpy: '', version: null, missing: true };
}

/** A máquina tem o C4D (o Redshift, o probe do `.c4d`). */
export function hasC4d(install: Pick<C4dInstall, 'missing'>): boolean {
  return install.missing !== true;
}

/** O pedaço do sistema de arquivos que a busca usa (o teste passa um de mentira). */
export interface InstallFs {
  exists(path: string): boolean;
  isDirectory(path: string): boolean;
  list(path: string): string[];
  readText(path: string): string | null;
}

export const realFs: InstallFs = {
  exists: (path) => existsSync(path),
  isDirectory: (path) => {
    try {
      return statSync(path).isDirectory();
    } catch {
      return false;
    }
  },
  list: (path) => {
    try {
      return readdirSync(path);
    } catch {
      return [];
    }
  },
  readText: (path) => {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return null;
    }
  },
};

// ─────────────────────────────── A versão ───────────────────────────────

/** `2026_4_0_061d550da2a6_2875090037` → `2026.4`; `2026_4_1_…` → `2026.4.1`. */
export function parseBuildTxt(text: string): string | null {
  const match = /^(\d{4})_(\d+)_(\d+)/u.exec(text.trim());
  if (match === null) return null;
  const [, major, minor, patch] = match;
  return Number(patch) === 0 ? `${major}.${Number(minor)}` : `${major}.${Number(minor)}.${Number(patch)}`;
}

/** Do nome da pasta: `cinema4dr2026.400` → `2026.4`; `Maxon Cinema 4D 2026` → `2026`. */
export function versionFromFolder(name: string): string | null {
  const linux = /^cinema4dr(\d{4})\.(\d)(\d{2})$/iu.exec(name);
  if (linux !== null) {
    const [, major, minor, patch] = linux;
    return Number(patch) === 0 ? `${major}.${Number(minor)}` : `${major}.${Number(minor)}.${Number(patch)}`;
  }
  const named = /^Maxon Cinema 4D (\d{4})(?:\.(\d+))?\b/iu.exec(name);
  if (named !== null) return named[2] === undefined ? `${named[1]}` : `${named[1]}.${Number(named[2])}`;
  return null;
}

/** Ordena versões: `[2026, 4, 1]`. */
function versionKey(version: string | null): number[] {
  return (version ?? '0').split('.').map((part) => Number(part) || 0);
}

export function compareVersions(a: string | null, b: string | null): number {
  const ka = versionKey(a);
  const kb = versionKey(b);
  for (let i = 0; i < Math.max(ka.length, kb.length); i += 1) {
    const diff = (ka[i] ?? 0) - (kb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

// ─────────────────────────────── Achar ───────────────────────────────

/** A instalação nesta pasta, ou `null` se ela não tem o `Commandline`. */
export function installAt(platform: Platform, dir: string, fs: InstallFs = realFs): C4dInstall | null {
  const path = pathFor(platform);
  let binDir = dir;
  let commandline: string;
  let c4dpy: string;
  if (platform === 'darwin') {
    commandline = path.join(dir, 'Commandline.app', 'Contents', 'MacOS', 'Commandline');
    c4dpy = path.join(dir, 'c4dpy.app', 'Contents', 'MacOS', 'c4dpy');
  } else if (platform === 'win32') {
    commandline = path.join(dir, 'Commandline.exe');
    c4dpy = path.join(dir, 'c4dpy.exe');
  } else {
    // A pasta da instalação (`cinema4dr2026.400`) ou a `bin` dentro dela: as duas valem.
    if (fs.exists(path.join(dir, 'bin', 'Commandline'))) binDir = path.join(dir, 'bin');
    commandline = path.join(binDir, 'Commandline');
    c4dpy = path.join(binDir, 'c4dpy');
  }
  if (!fs.exists(commandline)) return null;
  const build = fs.readText(path.join(binDir, 'resource', 'build.txt'));
  const version = (build === null ? null : parseBuildTxt(build)) ?? versionFromFolder(path.basename(dir));
  return { platform, dir, binDir, commandline, c4dpy, version };
}

/** As pastas onde cada sistema instala o C4D, e o nome que a pasta tem. */
function searchPlaces(platform: Platform, env: Readonly<Record<string, string | undefined>>): { roots: string[]; folder: RegExp } {
  if (platform === 'darwin') return { roots: ['/Applications'], folder: /^Maxon Cinema 4D \d{4}/iu };
  if (platform === 'win32') {
    const roots = [env['ProgramW6432'], env['ProgramFiles'], 'C:\\Program Files'].filter((root): root is string => root !== undefined && root !== '');
    return { roots: [...new Set(roots)], folder: /^Maxon Cinema 4D \d{4}/iu };
  }
  return { roots: ['/opt/maxon'], folder: /^cinema4dr\d{4}\.\d+$/iu };
}

export interface C4dSearch {
  readonly install: C4dInstall | null;
  /** Todas as instalações achadas, da mais nova para a mais velha. */
  readonly found: readonly C4dInstall[];
  /** Um aviso para o log (achou só uma versão que não é a da casa). */
  readonly warning: string | null;
  /** Onde procurou (para a frase de "não achei"). */
  readonly searched: readonly string[];
}

/**
 * O C4D que o agente vai usar: o `c4dDir` da configuração, se veio (e tem que ter o `Commandline`),
 * ou o 2026 mais novo das pastas de sempre.
 */
export function findC4d(platform: Platform, env: Readonly<Record<string, string | undefined>>, configured: string | null, fs: InstallFs = realFs): C4dSearch {
  const path = pathFor(platform);
  if (configured !== null) {
    const install = installAt(platform, configured, fs);
    return { install, found: install === null ? [] : [install], warning: null, searched: [configured] };
  }
  const { roots, folder } = searchPlaces(platform, env);
  const found: C4dInstall[] = [];
  for (const root of roots) {
    for (const name of fs.list(root)) {
      if (!folder.test(name)) continue;
      const dir = path.join(root, name);
      if (!fs.isDirectory(dir)) continue;
      const install = installAt(platform, dir, fs);
      if (install !== null) found.push(install);
    }
  }
  found.sort((a, b) => compareVersions(b.version, a.version));
  const preferred = found.find((install) => versionKey(install.version)[0] === PREFERRED_C4D_MAJOR) ?? null;
  const install = preferred ?? found[0] ?? null;
  const warning = preferred === null && install !== null ? `Cinema 4D ${PREFERRED_C4D_MAJOR} not found; using ${install.version ?? 'the one'} at ${install.dir}.` : null;
  return { install, found, warning, searched: roots };
}

// ─────────────────────────────── As linhas de comando ───────────────────────────────

/** O que lançar: o executável, os argumentos (sem shell), a pasta e as variáveis a mais. */
export interface LaunchSpec {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
}

export interface RenderTarget {
  /** A cena, já no cache do agente. */
  readonly scene: string;
  readonly start: number;
  readonly end: number;
  readonly step: number;
  /** `null`: o take atual da cena. */
  readonly take: string | null;
  /** A pasta do job (`<workDir>/out/job-12`). */
  readonly outDir: string;
  /** O começo do nome dos arquivos (`rende-teste` → `rende-teste0001.png`). */
  readonly base: string;
  /** As GPUs da pista (0.8.0): um `-redshift-gpu <i>` para cada. Vazio (o padrão): nenhum. */
  readonly gpus?: readonly number[];
  /** Troca o valor do `-redshift-log-console` da receita (`Info`, `Debug`). Sem ele, o da receita. */
  readonly redshiftLog?: string;
}

/**
 * Os argumentos do `Commandline` (a especificação, seção "O C4D"). Desde a receita (20/12/2026), os
 * argumentos de cada placa (`render.gpu_args`, o `-redshift-gpu`) e os do fim (`render.extra_args`, o
 * `-redshift-log-console`) vêm dela; o resto é do adaptador `c4d`. O `redshiftLog` da configuração (medir
 * as fases do frame) troca o valor do `-redshift-log-console` da receita: é legado, e só do Redshift.
 */
export function commandlineArgs(platform: Platform, target: RenderTarget, recipe: Recipe = REDSHIFT_RECIPE): string[] {
  const path = pathFor(platform);
  const gpuArgs = recipe.render.gpu_args ?? [];
  const extra = (recipe.render.extra_args ?? []).map((value) => fill(value, {}));
  const logAt = extra.indexOf('-redshift-log-console');
  if (target.redshiftLog !== undefined && logAt >= 0 && logAt + 1 < extra.length) extra[logAt + 1] = target.redshiftLog;
  return [
    '-nogui',
    ...(platform === 'darwin' ? [] : ['-noopengl']),
    '-render',
    target.scene,
    '-frame',
    String(target.start),
    String(target.end),
    String(target.step),
    ...(target.take === null ? [] : ['-take', target.take]),
    ...(target.gpus ?? []).flatMap((gpu) => gpuArgs.map((value) => fill(value, { gpu: String(gpu) }))),
    '-oimage',
    path.join(target.outDir, target.base),
    '-omultipass',
    path.join(target.outDir, 'AOV', `${target.base}_AOV`),
    ...extra,
  ];
}

export interface ProbeTarget {
  /** O `probe.py` que o agente escreveu na pasta de trabalho. Caminho ABSOLUTO: com um relativo, o `c4dpy` procura numa pasta dele. */
  readonly script: string;
  readonly scene: string;
  readonly out: string;
  readonly thumb: string;
}

/**
 * Os argumentos do `c4dpy`: o script, a cena logo depois (como no teste da torre) e as opções do
 * `probe.py`. O `-noopengl` vai ANTES do script: ali o C4D o consome e ele não chega ao Python.
 * (Achado de 13/10/2026: o `c4dpy` some com alguns argumentos curtos — `c4dpy script.py a b` chega
 * ao script como `[script.py, b]` —, mas caminhos e `--opções` passam inteiros.)
 */
export function c4dpyArgs(platform: Platform, target: ProbeTarget): string[] {
  return [...(platform === 'darwin' ? [] : ['-noopengl']), target.script, target.scene, '--out', target.out, '--thumb', target.thumb];
}

/** Embrulha o executável do C4D do jeito de cada sistema. `arch` é o do processo do agente. */
function launch(install: C4dInstall, executable: string, args: readonly string[], arch: string): LaunchSpec {
  const env = { ...LICENSE_ENV };
  if (install.platform === 'darwin') {
    return arch === 'arm64'
      ? { command: '/usr/bin/arch', args: ['-arm64', executable, ...args], cwd: install.binDir, env }
      : { command: executable, args, cwd: install.binDir, env };
  }
  if (install.platform === 'win32') return { command: executable, args, cwd: install.binDir, env };
  const program = pathFor('linux').basename(executable);
  return {
    command: '/bin/bash',
    args: ['-c', `. ./setup_c4d_env && exec ./${program} "$@"`, 'rende-agent', ...args],
    cwd: install.binDir,
    env: { ...env, LC_ALL: 'en_US.UTF-8' },
  };
}

export function renderLaunch(install: C4dInstall, target: RenderTarget, arch: string, recipe: Recipe = REDSHIFT_RECIPE): LaunchSpec {
  return launch(install, install.commandline, commandlineArgs(install.platform, target, recipe), arch);
}

export function probeLaunch(install: C4dInstall, target: ProbeTarget, arch: string): LaunchSpec {
  return launch(install, install.c4dpy, c4dpyArgs(install.platform, target), arch);
}

/** A linha para o log: o comando como alguém digitaria (com aspas onde tem espaço). Não tem segredo. */
export function describeLaunch(spec: LaunchSpec): string {
  const quote = (part: string): string => (/^[\w@%+=:,./-]+$/u.test(part) ? part : `"${part.replace(/(["\\$`])/gu, '\\$1')}"`);
  const env = Object.entries(spec.env).map(([name, value]) => `${name}=${quote(value)}`);
  return [...env, quote(spec.command), ...spec.args.map(quote)].join(' ');
}
