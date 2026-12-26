/** A trava da pasta de trabalho: um agente só, e a trava de um agente morto não segura o próximo. */

import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { lockWorkDir, processIdentity } from '../agent/agent';

let root: string;
const lock = (): string => join(root, 'agent.lock');

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'rende-lock-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const always = (): boolean => true;
const identities = (table: Record<number, string>) => async (pid: number) => table[pid] ?? null;

describe('the work folder lock', () => {
  it('writes the pid and who it is, and goes away at the end', async () => {
    const unlock = await lockWorkDir(root, always, identities({ [process.pid]: 'boot-b:50' }));
    expect(await readFile(lock(), 'utf8')).toBe(`${process.pid}\nboot-b:50\n`);
    await unlock();
    expect(await stat(lock()).catch(() => null)).toBeNull();
  });

  it('refuses while the same agent is alive', async () => {
    await writeFile(lock(), '999999\nboot-b:10\n');
    await expect(lockWorkDir(root, always, identities({ [process.pid]: 'boot-b:50', 999999: 'boot-b:10' }))).rejects.toThrow(/Another Rende agent \(pid 999999\)/u);
  });

  it('takes the lock of a dead agent whose pid now belongs to something else (power cut)', async () => {
    await writeFile(lock(), '999999\nboot-a:10\n');
    await lockWorkDir(root, always, identities({ [process.pid]: 'boot-b:50', 999999: 'boot-b:12' }));
    expect(await readFile(lock(), 'utf8')).toContain(`${process.pid}\n`);
  });

  it('keeps the old rule without an identity: a live pid holds it, a dead one or an empty file does not', async () => {
    const none = identities({});
    await writeFile(lock(), '999999\n');
    await expect(lockWorkDir(root, always, none)).rejects.toThrow(/Another Rende agent/u);
    await (await lockWorkDir(root, () => false, none))();
    await writeFile(lock(), '');
    await lockWorkDir(root, always, none);
    expect(await readFile(lock(), 'utf8')).toBe(`${process.pid}\n`);
  });
});

describe('who a process is, from /proc', () => {
  it('is the boot and the start time, even with spaces and parentheses in the name', async () => {
    await mkdir(join(root, 'sys', 'kernel', 'random'), { recursive: true });
    await mkdir(join(root, '42'));
    await writeFile(join(root, 'sys', 'kernel', 'random', 'boot_id'), 'boot-x\n');
    const fields = Array.from({ length: 30 }, (_, index) => String(index + 3));
    await writeFile(join(root, '42', 'stat'), `42 (JS Helper (x)) ${fields.join(' ')}\n`);
    // O campo 22 do `proc(5)`: a hora de início.
    expect(await processIdentity(42, root)).toBe('boot-x:22');
    expect(await processIdentity(43, root)).toBeNull();
  });
});
