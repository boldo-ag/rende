/**
 * AS PEÇAS DE RODAR DO AGENTE: o cliente da API (`agent/api.ts`, com um `fetch` de mentira), as
 * esperas (`agent/backoff.ts`), o que ele conta da máquina (`agent/system.ts`), o log sem o token
 * (`agent/logger.ts`) e o processo do C4D (`agent/process.ts`) — inclusive matar a árvore inteira,
 * com processos de verdade (só macOS e Linux).
 */
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AgentHttpError, AgentNetworkError, createApi, isNotHeld, isRetryable } from '../agent/api';
import { backoffDelay, retry, sleep } from '../agent/backoff';
import { createLogger, redact } from '../agent/logger';
import { childEnv, descendantsFrom, startProcess } from '../agent/process';
import { parseNvidiaSmi, parseSystemProfiler, parseWindowsVideoControllers } from '../agent/system';
import { mintMachineToken } from '../src/lib/agent/token';

const TOKEN = mintMachineToken().token;

// ─────────────────────────────── a API ───────────────────────────────

interface Seen {
  url: string;
  init: RequestInit;
}

function fakeFetch(reply: (url: string) => Response | Promise<Response>): { fetch: typeof fetch; seen: Seen[] } {
  const seen: Seen[] = [];
  const fn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    seen.push({ url, init: init ?? {} });
    return reply(url);
  };
  return { fetch: fn as typeof fetch, seen };
}

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('the API client', () => {
  it('posts JSON with the token and checks the answer against the protocol', async () => {
    const { fetch, seen } = fakeFetch(() => json({ stop: false, leaseSeconds: 180 }));
    const api = createApi({ serverUrl: 'http://localhost:3005', token: TOKEN, userAgent: 'rende-agent/test', fetch });
    expect(await api.heartbeat('t1', 3)).toEqual({ stop: false, leaseSeconds: 180, yield: false, update: false });
    expect(seen[0]?.url).toBe('http://localhost:3005/api/agent/heartbeat');
    expect(seen[0]?.init.method).toBe('POST');
    expect(seen[0]?.init.headers).toMatchObject({ authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' });
    expect(JSON.parse(String(seen[0]?.init.body))).toEqual({ taskId: 't1', framesDone: 3 });
  });

  it('turns the server errors into AgentHttpError (409 = not ours anymore) and silence into AgentNetworkError', async () => {
    const conflict = fakeFetch(() => json({ error: { code: 'CONFLICT', message: 'This task is not running on this machine anymore.', details: { reason: 'TASK_NOT_HELD' } } }, 409));
    const error = await createApi({ serverUrl: 'http://localhost:3005', token: TOKEN, userAgent: 'x', fetch: conflict.fetch })
      .complete('t1', { framesDone: 1, renderSeconds: 1 })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AgentHttpError);
    expect(error).toMatchObject({ status: 409, code: 'CONFLICT', reason: 'TASK_NOT_HELD' });
    expect(isNotHeld(error)).toBe(true);
    expect(isRetryable(error)).toBe(false);

    const down = fakeFetch(() => {
      throw new TypeError('fetch failed');
    });
    const offline = await createApi({ serverUrl: 'http://localhost:3005', token: TOKEN, userAgent: 'x', fetch: down.fetch })
      .claim()
      .catch((caught: unknown) => caught);
    expect(offline).toBeInstanceOf(AgentNetworkError);
    expect(isRetryable(offline)).toBe(true);
    expect(String((offline as Error).message)).not.toContain(TOKEN);

    expect(isRetryable(new AgentHttpError(502, null, null, 'bad gateway'))).toBe(true);
    const weird = await createApi({ serverUrl: 'http://localhost:3005', token: TOKEN, userAgent: 'x', fetch: fakeFetch(() => json({ hello: 'there' })).fetch })
      .claim()
      .catch((caught: unknown) => caught);
    expect(weird).toMatchObject({ code: 'BAD_RESPONSE' });
  });

  it('sends release to the task route, with an empty body', async () => {
    const { fetch, seen } = fakeFetch(() => json({ ok: true }));
    await createApi({ serverUrl: 'http://localhost:3005', token: TOKEN, userAgent: 'x', fetch }).release('task 1');
    expect(seen[0]?.url).toBe('http://localhost:3005/api/agent/tasks/task%201/release');
    expect(JSON.parse(String(seen[0]?.init.body))).toEqual({});
  });

  it('asks for a task on a side of the machine, and sends yield to the task route (marco 5)', async () => {
    const { fetch, seen } = fakeFetch((url) => (url.endsWith('/claim') ? json({ task: null }) : json({ ok: true, kept: 3, requeued: 7 })));
    const api = createApi({ serverUrl: 'http://localhost:3005', token: TOKEN, userAgent: 'x', fetch });
    expect(await api.claim()).toBeNull();
    expect(await api.claim('probe')).toBeNull();
    expect(await api.claim('render', 1)).toBeNull();
    expect(await api.yieldTask('t1', { framesDone: 3, renderSeconds: 9 })).toEqual({ ok: true, kept: 3, requeued: 7 });
    expect(seen.map((call) => [call.url.replace('http://localhost:3005', ''), JSON.parse(String(call.init.body))])).toEqual([
      ['/api/agent/claim', { slot: 'render', lane: 0, upscale: true }],
      ['/api/agent/claim', { slot: 'probe', lane: 0, upscale: true }],
      ['/api/agent/claim', { slot: 'render', lane: 1, upscale: true }],
      ['/api/agent/tasks/t1/yield', { framesDone: 3, renderSeconds: 9 }],
    ]);
  });
});

// ─────────────────────────────── as esperas ───────────────────────────────

describe('backoff and retry', () => {
  it('doubles the wait up to the ceiling, with ±20 % of luck', () => {
    expect([1, 2, 3, 4].map((attempt) => backoffDelay(attempt, {}, () => 0.5))).toEqual([1000, 2000, 4000, 8000]);
    expect(backoffDelay(20, { maxMs: 60_000 }, () => 0.5)).toBe(60_000);
    expect(backoffDelay(1, {}, () => 0)).toBe(800);
    expect(backoffDelay(1, {}, () => 1)).toBe(1200);
  });

  it('tries again only what is worth it, and stops when the agent stops', async () => {
    let calls = 0;
    const flaky = async (): Promise<string> => {
      calls += 1;
      if (calls < 3) throw new AgentNetworkError('down');
      return 'ok';
    };
    expect(await retry(flaky, { isRetryable, backoff: { baseMs: 1, maxMs: 2 } })).toBe('ok');
    expect(calls).toBe(3);

    calls = 0;
    const conflict = async (): Promise<string> => {
      calls += 1;
      throw new AgentHttpError(409, 'CONFLICT', 'TASK_NOT_HELD', 'not yours');
    };
    await expect(retry(conflict, { isRetryable, backoff: { baseMs: 1 } })).rejects.toMatchObject({ status: 409 });
    expect(calls).toBe(1);

    const stop = new AbortController();
    stop.abort();
    await expect(retry(async () => Promise.reject(new AgentNetworkError('down')), { isRetryable, signal: stop.signal })).rejects.toBeInstanceOf(AgentNetworkError);
    const started = Date.now();
    await sleep(10_000, stop.signal);
    expect(Date.now() - started).toBeLessThan(500);
  });
});

// ─────────────────────────────── a máquina e o log ───────────────────────────────

describe('the machine', () => {
  it('reads the GPUs of each system', () => {
    expect(parseNvidiaSmi('NVIDIA GeForce RTX 4090\nNVIDIA GeForce RTX 4090\n')).toEqual(['NVIDIA GeForce RTX 4090', 'NVIDIA GeForce RTX 4090']);
    expect(parseNvidiaSmi('No devices were found\n')).toEqual([]);
    expect(parseSystemProfiler(JSON.stringify({ SPDisplaysDataType: [{ _name: 'Apple M5 Max', sppci_model: 'Apple M5 Max' }] }))).toEqual(['Apple M5 Max']);
    expect(parseSystemProfiler('not json')).toEqual([]);
    expect(parseWindowsVideoControllers('NVIDIA RTX 6000 Ada Generation\r\nMicrosoft Remote Display Adapter\r\n')).toEqual(['NVIDIA RTX 6000 Ada Generation']);
  });

  it('never writes the token in the log', () => {
    const lines: string[] = [];
    const logger = createLogger({ out: (line) => lines.push(line), err: (line) => lines.push(line) }, () => new Date(2026, 9, 13, 5, 40, 12));
    logger.setName('BLUE-MAC');
    logger.info(`hello with ${TOKEN}`);
    logger.warn('heartbeat failed');
    expect(lines).toEqual([`2026-10-13 05:40:12 [BLUE-MAC] hello with rende_m_[redacted]\n`, '2026-10-13 05:40:12 [BLUE-MAC] warning: heartbeat failed\n']);
    expect(redact(`Bearer ${TOKEN}`)).toBe('Bearer rende_m_[redacted]');
  });
});

// ─────────────────────────────── o processo ───────────────────────────────

describe('the Cinema 4D process', () => {
  it('runs without the Rende variables (the token never reaches Cinema 4D)', () => {
    const env = childEnv({ PATH: '/bin', RENDE_AGENT_TOKEN: TOKEN, RENDE_TOKEN_FILE: '/x', DATABASE_URL: 'postgres://x', HOME: '/Users/a' }, { g_licenseModel: 'LICENSEMODEL::MAXONAPP' });
    expect(env).toEqual({ PATH: '/bin', HOME: '/Users/a', g_licenseModel: 'LICENSEMODEL::MAXONAPP' });
  });

  it('finds every descendant in the ps table', () => {
    const table = ['  10   1', '  11  10', '  12  11', '  13  10', '  20   1', '  21  20'].join('\n');
    expect(descendantsFrom(table, 10).sort()).toEqual([11, 12, 13]);
    expect(descendantsFrom(table, 99)).toEqual([]);
  });

  describe.skipIf(process.platform === 'win32')('on macOS and Linux', () => {
    let dir: string;

    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), 'rende-process-'));
    });

    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    /** Os processos cujo comando É `command` (`sleep 3131`), ou o contém (`contains`). */
    const pidsOf = (command: string, contains = false): number[] =>
      execFileSync('ps', ['-A', '-o', 'pid=,command='])
        .toString()
        .split('\n')
        .map((line) => /^\s*(\d+)\s+(.*)$/u.exec(line))
        .filter((match): match is RegExpExecArray => match !== null && (contains ? (match[2] ?? '').includes(command) : (match[2] ?? '').trim() === command))
        .map((match) => Number(match[1]));

    it('logs every line, keeps the tail without the progress lines, and reports the exit code', async () => {
      const logFile = join(dir, 'logs', 'task.log');
      const lines: string[] = [];
      const run = startProcess(
        { command: '/bin/sh', args: ['-c', 'echo "Progress: 10%"; echo "Rendering frame 1 at now"; echo "boom" >&2; echo "Progress: 100%"; exit 3'], cwd: dir, env: { RENDE_TEST: 'x' } },
        { logFile, header: ['[header]'], onLine: (line) => lines.push(line) },
      );
      const result = await run.done;
      expect(result).toMatchObject({ exitCode: 3, killedBecause: null, spawnError: null });
      expect(lines).toEqual(expect.arrayContaining(['Rendering frame 1 at now', 'boom']));
      expect(run.tail(8192)).not.toContain('Progress');
      expect(run.lastLine()).not.toMatch(/Progress/u);
      const log = await readFile(logFile, 'utf8');
      expect(log.startsWith('[header]\n')).toBe(true);
      expect(log).toContain('Progress: 100%');
    });

    it('kills the whole tree, grandchildren included, and leaves no orphan', async () => {
      // Durações que nenhum outro `sleep` da máquina vai ter: é por elas que a sobra é procurada.
      const marker = `rende-tree-${Date.now()}`;
      const script = `sleep 3131 & (sleep 3171 & wait) & echo started; wait # ${marker}`;
      const run = startProcess({ command: '/bin/sh', args: ['-c', script], cwd: dir, env: {} }, { logFile: join(dir, 'tree.log') });
      for (let i = 0; i < 100 && pidsOf('sleep 3171').length + pidsOf('sleep 3131').length < 2; i += 1) await sleep(50);
      expect(pidsOf('sleep 3131')).toHaveLength(1);
      expect(pidsOf('sleep 3171')).toHaveLength(1);

      await run.kill('test');
      const result = await run.done;
      expect(result.killedBecause).toBe('test');
      expect([...pidsOf(marker, true), ...pidsOf('sleep 3131'), ...pidsOf('sleep 3171')]).toEqual([]);
      const pid = run.pid;
      expect(pid).toBeDefined();
      if (pid !== undefined) expect(() => process.kill(-pid, 0)).toThrow();
    });

    it('says so when the executable does not exist', async () => {
      const result = await startProcess({ command: join(dir, 'no-such-commandline'), args: [], cwd: dir, env: {} }, { logFile: join(dir, 'x.log') }).done;
      expect(result.spawnError).toMatch(/ENOENT/u);
    });
  });
});
