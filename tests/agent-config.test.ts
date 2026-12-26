/**
 * A CONFIGURAÇÃO DO AGENTE (`agent/config.ts`): ambiente acima do arquivo acima dos padrões; o token
 * só do ambiente ou do `tokenFile` (nunca da linha de comando nem do JSON) e nunca impresso; `http`
 * só para esta máquina; os padrões de cada sistema e os do `--dev`.
 */
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ConfigError, defaultWorkDir, describeConfig, loadConfig, normalizeServerUrl, parseArgs, runningFromSource, type ConfigSources } from '../agent/config';
import { AGENT_VERSION } from '../agent/version';
import { mintMachineToken } from '../src/lib/agent/token';
import packageJson from '../package.json';

const TOKEN = mintMachineToken().token;
const HOME = '/Users/test';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'rende-config-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function sources(overrides: Partial<ConfigSources> = {}): ConfigSources {
  return {
    cli: parseArgs([]),
    env: {},
    platform: 'darwin',
    home: HOME,
    cwd: dir,
    executablePath: '/opt/homebrew/bin/bun',
    ...overrides,
  };
}

function failure(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return (error as Error).message;
  }
  throw new Error('expected a ConfigError');
}

describe('the command line', () => {
  it('reads the options, and refuses the token', () => {
    expect(parseArgs(['--config', 'a.json', '--dev', '--exit-when-idle', '20'])).toEqual({ command: 'run', configPath: 'a.json', dev: true, exitWhenIdleSeconds: 20 });
    expect(parseArgs(['--version']).command).toBe('version');
    expect(parseArgs(['--check']).command).toBe('check');
    expect(failure(() => parseArgs(['--token', TOKEN]))).toMatch(/never goes on the command line/u);
    expect(failure(() => parseArgs([`--token=${TOKEN}`]))).not.toContain(TOKEN);
    expect(failure(() => parseArgs(['--frobnicate']))).toMatch(/Unknown option/u);
    expect(failure(() => parseArgs(['--config']))).toMatch(/needs a value/u);
  });

  it('knows when it runs from the source (bun) and when it is the compiled executable', () => {
    expect(runningFromSource('/opt/homebrew/bin/bun')).toBe(true);
    expect(runningFromSource('C:\\Users\\x\\.bun\\bin\\bun.exe')).toBe(true);
    expect(runningFromSource('/usr/local/bin/rende-agent-macos-arm64')).toBe(false);
  });

  it('has the version of package.json', () => {
    expect(AGENT_VERSION).toBe(packageJson.version);
  });
});

describe('loadConfig', () => {
  it('takes the environment over the file, and the file over the defaults', async () => {
    const file = join(dir, 'rende-agent.json');
    await writeFile(file, JSON.stringify({ serverUrl: 'https://render.example.com', workDir: 'work', noProgressMinutes: 30, allowLocalScenes: false }));
    const config = loadConfig(sources({ cli: parseArgs(['--config', file]), env: { RENDE_AGENT_TOKEN: TOKEN, RENDE_NO_PROGRESS_MINUTES: '60' } }));
    expect(config).toMatchObject({
      serverUrl: 'https://render.example.com',
      token: TOKEN,
      tokenSource: 'RENDE_AGENT_TOKEN',
      workDir: join(dir, 'work'),
      c4dDir: null,
      allowLocalScenes: false,
      noProgressMinutes: 60,
      configFile: file,
      dev: false,
    });
  });

  it('reads the token from a tokenFile only its owner can read, and never prints it', async () => {
    const tokenFile = join(dir, 'machine.token');
    await writeFile(tokenFile, `${TOKEN}\n`, { mode: 0o600 });
    const config = loadConfig(sources({ env: { RENDE_SERVER_URL: 'https://render.example.com', RENDE_TOKEN_FILE: tokenFile } }));
    expect(config.token).toBe(TOKEN);
    expect(config.tokenSource).toBe(`tokenFile ${tokenFile}`);
    expect(describeConfig(config).join('\n')).not.toContain(TOKEN);

    await chmod(tokenFile, 0o644);
    const message = failure(() => loadConfig(sources({ env: { RENDE_SERVER_URL: 'https://render.example.com', RENDE_TOKEN_FILE: tokenFile } })));
    expect(message).toMatch(/can be read by other users.*chmod 600/u);
    expect(message).not.toContain(TOKEN);
  });

  it('refuses a token in the JSON file, unknown fields, a missing token and a token that is not a machine token', async () => {
    const file = join(dir, 'rende-agent.json');
    await writeFile(file, JSON.stringify({ serverUrl: 'https://render.example.com', token: TOKEN }));
    const inFile = failure(() => loadConfig(sources({ cli: parseArgs(['--config', file]) })));
    expect(inFile).toMatch(/Do not put the token in the config file/u);
    expect(inFile).not.toContain(TOKEN);

    await writeFile(file, JSON.stringify({ serverUrl: 'https://render.example.com', workdir: '/x' }));
    expect(failure(() => loadConfig(sources({ cli: parseArgs(['--config', file]), env: { RENDE_AGENT_TOKEN: TOKEN } })))).toMatch(/not valid.*serverUrl, tokenFile, workDir/u);

    expect(failure(() => loadConfig(sources({ env: { RENDE_SERVER_URL: 'https://render.example.com' } })))).toMatch(/token is missing/u);
    const bad = failure(() => loadConfig(sources({ env: { RENDE_SERVER_URL: 'https://render.example.com', RENDE_AGENT_TOKEN: 'other_abc123' } })));
    expect(bad).toMatch(/not a Rende machine token/u);
    expect(bad).not.toContain('other_abc123');
  });

  it('sends the token in clear text only to this machine', () => {
    expect(normalizeServerUrl('https://render.example.com/', false)).toBe('https://render.example.com');
    expect(normalizeServerUrl('http://localhost:3005', false)).toBe('http://localhost:3005');
    expect(normalizeServerUrl('http://127.0.0.1:3005/', true)).toBe('http://127.0.0.1:3005');
    expect(failure(() => normalizeServerUrl('http://192.168.0.10:3005', false))).toMatch(/must use https/u);
    expect(failure(() => normalizeServerUrl('https://render.example.com', true))).toMatch(/--dev only talks to a panel on this machine/u);
    expect(failure(() => normalizeServerUrl('ftp://x', false))).toMatch(/must start with https/u);
    expect(failure(() => normalizeServerUrl('https://render.example.com/?token=1', false))).toMatch(/only the address/u);
  });

  it('in --dev, talks to the local panel, takes local scenes and keeps its own work folder', () => {
    const config = loadConfig(sources({ cli: parseArgs(['--dev']), env: { RENDE_AGENT_TOKEN: TOKEN } }));
    expect(config).toMatchObject({ serverUrl: 'http://localhost:3005', allowLocalScenes: true, workDir: `${HOME}/Library/Application Support/Rende/agent-dev`, noProgressMinutes: 45, dev: true });
    expect(failure(() => loadConfig(sources({ env: { RENDE_AGENT_TOKEN: TOKEN } })))).toMatch(/serverUrl is missing/u);
    expect(loadConfig(sources({ cli: parseArgs(['--dev']), env: { RENDE_AGENT_TOKEN: TOKEN, RENDE_ALLOW_LOCAL_SCENES: 'false' } })).allowLocalScenes).toBe(false);
  });

  it('has a work folder for each system', () => {
    expect(defaultWorkDir('darwin', {}, '/Users/ana')).toBe('/Users/ana/Library/Application Support/Rende/agent');
    expect(defaultWorkDir('win32', { ProgramData: 'C:\\ProgramData' }, 'C:\\Users\\ana')).toBe('C:\\ProgramData\\Rende\\agent');
    expect(defaultWorkDir('linux', {}, '/home/ana')).toBe('/home/ana/.local/share/rende-agent');
    expect(defaultWorkDir('linux', {}, '/home/ana', true)).toBe('/home/ana/.local/share/rende-agent-dev');
  });
});
