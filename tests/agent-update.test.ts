/**
 * O AGENTE SE ATUALIZA SOZINHO (`agent/update.ts`, marco 8): os nomes da troca, quem pode se trocar, a
 * troca que dá certo (o novo no lugar, o de antes ao lado) e as que dão errado (o atual fica onde está).
 */
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { canSelfUpdate, EXIT_UPDATE, isCompiledAgent, removeOldExecutable, selfUpdate, updatePaths } from '../agent/update';

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'rende-update-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function serve(body: string, length = body.length, status = 200): typeof fetch {
  return (async () => new Response(status === 200 ? body : 'nope', { status, headers: { 'content-length': String(length) } })) as typeof fetch;
}

describe('who updates itself', () => {
  it('names the files of the swap beside the executable', () => {
    expect(updatePaths('/opt/rende/rende-agent')).toEqual({ current: '/opt/rende/rende-agent', incoming: '/opt/rende/rende-agent.new', old: '/opt/rende/rende-agent.old' });
    expect(updatePaths('/c/Rende/rende-agent.exe')).toEqual({ current: '/c/Rende/rende-agent.exe', incoming: '/c/Rende/rende-agent.new.exe', old: '/c/Rende/rende-agent.old.exe' });
  });

  it('only the compiled agent, on Windows and Linux (the Mac runs it by hand; dev runs it on Bun)', () => {
    expect(isCompiledAgent('/c/Rende/rende-agent.exe')).toBe(true);
    expect(isCompiledAgent('/usr/local/bin/bun')).toBe(false);
    expect(canSelfUpdate('win32', '/c/Rende/rende-agent.exe')).toBe(true);
    expect(canSelfUpdate('linux', '/opt/rende/rende-agent')).toBe(true);
    expect(canSelfUpdate('darwin', '/x/rende-agent-macos-arm64')).toBe(false);
    expect(canSelfUpdate('win32', '/c/bun.exe')).toBe(false);
    expect(EXIT_UPDATE).toBe(75);
  });
});

describe('the swap', () => {
  const options = (fetchImpl: typeof fetch, said = 'rende-agent 0.13.0 (linux-x64, bun 1.4.2)') => ({
    serverUrl: 'https://rende.example',
    token: 'rende_m_test',
    platform: 'linux' as const,
    execPath: join(root, 'rende-agent'),
    userAgent: 'rende-agent/test',
    fetch: fetchImpl,
    versionOf: async () => said,
  });

  it('downloads, checks --version and puts the new one in place, keeping the one before beside it', async () => {
    await writeFile(join(root, 'rende-agent'), 'old binary');
    expect(await selfUpdate(options(serve('new binary')))).toBe('rende-agent 0.13.0 (linux-x64, bun 1.4.2)');
    expect(await readFile(join(root, 'rende-agent'), 'utf8')).toBe('new binary');
    expect(await readFile(join(root, 'rende-agent.old'), 'utf8')).toBe('old binary');
    expect((await readdir(root)).sort()).toEqual(['rende-agent', 'rende-agent.old']);
    // Quando o novo liga, o de antes sai.
    expect(await removeOldExecutable(join(root, 'rende-agent'))).toBe(true);
    expect(await removeOldExecutable(join(root, 'rende-agent'))).toBe(false);
  });

  it('keeps the current one when the download is cut, the server refuses, or the new one does not say it is the agent', async () => {
    await writeFile(join(root, 'rende-agent'), 'old binary');
    await expect(selfUpdate(options(serve('new', 100)))).rejects.toThrow(/3 of 100 bytes/u);
    await expect(selfUpdate(options(serve('x', 1, 404)))).rejects.toThrow(/answered 404/u);
    await expect(selfUpdate(options(serve('new binary'), 'Segmentation fault'))).rejects.toThrow(/said "Segmentation fault"/u);
    expect(await readFile(join(root, 'rende-agent'), 'utf8')).toBe('old binary');
    expect(await readdir(root)).toEqual(['rende-agent']);
  });

  it('does not touch an agent that does not update itself', async () => {
    await expect(selfUpdate({ ...options(serve('new')), platform: 'darwin' })).rejects.toThrow(/does not update itself/u);
  });
});
