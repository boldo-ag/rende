/**
 * O DISCO DA MÁQUINA (`agent/disk.ts`, 0.12.0): abrir espaço (os crashes do C4D, as sobras, o cache
 * sem uso do mais antigo para o mais novo, e nunca o que uma tarefa segura), a arrumação de sempre,
 * a lista de pulos, e a cena que não cabe (`prepareScene`): recusada antes de baixar, e o disco que
 * enche no meio do download sem as cinco tentativas.
 */
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ClaimedTask } from '../src/lib/agent/protocol';
import {
  cacheEntries,
  ensureRoom,
  holdDir,
  isNoSpace,
  makeRoom,
  maxonPrefsRoot,
  NO_ROOM_SKIP_MS,
  NoRoomJobs,
  NoSpaceError,
  SCENE_READY_MARKER,
  tidy,
  trimBugReports,
  type FreeBytes,
} from '../agent/disk';
import { prepareScene } from '../agent/scene';

const GB = 1024 ** 3;
const DAY = 24 * 60 * 60 * 1000;

let root: string;
let work: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'rende-disk-'));
  work = join(root, 'work');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function setAge(path: string, daysAgo: number): Promise<void> {
  const at = new Date(Date.now() - daysAgo * DAY);
  await utimes(path, at, at);
}

/** Uma cena pronta no cache, usada pela última vez há `daysAgo` dias. */
async function cachedScene(id: string, daysAgo: number): Promise<string> {
  const dir = join(work, 'scenes', id);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'scene.c4d'), 'c4d');
  await writeFile(join(dir, SCENE_READY_MARKER), JSON.stringify({ file: 'scene.c4d' }));
  await setAge(join(dir, SCENE_READY_MARKER), daysAgo);
  return dir;
}

/** A pasta de frames de um job, mexida pela última vez há `daysAgo` dias. */
async function framesDir(job: number, daysAgo: number): Promise<string> {
  const dir = join(work, 'out', `job-${job}`);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'scene0001.png'), 'png');
  await setAge(dir, daysAgo);
  return dir;
}

/** O disco de mentira: cada pasta listada ocupa 10 GB enquanto existe; o resto do disco já está cheio. */
function fakeDisk(capacityGb: number, dirs: readonly string[]): FreeBytes {
  return async () => (capacityGb - dirs.filter((dir) => existsSync(dir)).length * 10) * GB;
}

describe('making room', () => {
  it('deletes the leftovers first, then the cache nobody uses, the oldest first, and stops as soon as it fits', async () => {
    const old = await cachedScene('old', 5);
    const mid = await cachedScene('mid', 2);
    const fresh = await cachedScene('fresh', 0);
    const frames = await framesDir(3, 1);
    const held = await cachedScene('held', 10);
    const leftover = join(work, 'scenes', 'abc.partial-999999');
    await mkdir(leftover, { recursive: true });
    const release = holdDir(held);
    try {
      // 70 GB, seis pastas de 10 GB: 10 GB livres. Pedindo 30, saem a sobra e a cena mais antiga.
      const free = await makeRoom(30 * GB, { workDir: work, prefsRoot: null, free: fakeDisk(70, [old, mid, fresh, frames, held, leftover]) });
      expect(free).toBe(30 * GB);
      expect([leftover, old].map((dir) => existsSync(dir))).toEqual([false, false]);
      expect([mid, fresh, frames, held].map((dir) => existsSync(dir))).toEqual([true, true, true, true]);
      // Nada de lixeira esquecida.
      expect((await readdir(join(work, 'scenes'))).filter((name) => name.includes('.trash-'))).toEqual([]);
    } finally {
      release();
    }
  });

  it('never deletes what a task holds, and says how much is missing when it still does not fit', async () => {
    const held = await cachedScene('held', 10);
    const frames = await framesDir(4, 9);
    const release = holdDir(held);
    const releaseFrames = holdDir(frames);
    try {
      const error = await ensureRoom(40 * GB, 'this scene', { workDir: work, prefsRoot: null, free: fakeDisk(40, [held, frames]) }).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(NoSpaceError);
      expect((error as NoSpaceError).detail).toBe('needs 40.0 GB, 20.0 GB free');
      expect((error as NoSpaceError).message).toMatch(/^Not enough disk space on this machine for this scene: it needs 40\.0 GB, 20\.0 GB free in /u);
      expect([held, frames].map((dir) => existsSync(dir))).toEqual([true, true]);
    } finally {
      release();
      releaseFrames();
    }
    // Solta, a pasta pode sair (o mesmo pedido agora cabe).
    await ensureRoom(30 * GB, 'this scene', { workDir: work, prefsRoot: null, free: fakeDisk(40, [held, frames]) });
    expect(existsSync(held)).toBe(false);
  });

  it('without the free space from the system, deletes nothing and lets the download try', async () => {
    const old = await cachedScene('old', 30);
    expect(await makeRoom(100 * GB, { workDir: work, prefsRoot: null, free: async () => null })).toBeNull();
    await ensureRoom(100 * GB, 'this scene', { workDir: work, prefsRoot: null, free: async () => null });
    expect(existsSync(old)).toBe(true);
  });

  it('holds count: two tasks on the same folder, and the folder is free only when both let go', async () => {
    const dir = await cachedScene('shared', 10);
    const first = holdDir(dir);
    const second = holdDir(dir);
    first();
    first(); // Soltar duas vezes conta uma.
    expect((await cacheEntries(work)).map((entry) => entry.path)).toEqual([]);
    second();
    expect((await cacheEntries(work)).map((entry) => entry.path)).toEqual([dir]);
  });
});

describe('the Cinema 4D crash reports', () => {
  it('keeps the newest 3 of each _bugreports folder, and making room starts with them', async () => {
    const prefs = join(root, 'Maxon');
    const crashes = join(prefs, 'Maxon Cinema 4D 2025_789E552B_x', '_bugreports');
    const other = join(prefs, 'Maxon Cinema 4D 2026_12345678', '_bugreports');
    await mkdir(crashes, { recursive: true });
    await mkdir(other, { recursive: true });
    for (let day = 1; day <= 5; day += 1) {
      await writeFile(join(crashes, `_BugReport_${day}.txt`), 'crash');
      await setAge(join(crashes, `_BugReport_${day}.txt`), day);
    }
    await mkdir(join(crashes, 'dump-6'));
    await setAge(join(crashes, 'dump-6'), 6);
    await writeFile(join(other, '_BugReport.txt'), 'crash');

    expect(await trimBugReports(prefs)).toBe(3);
    expect((await readdir(crashes)).sort()).toEqual(['_BugReport_1.txt', '_BugReport_2.txt', '_BugReport_3.txt']);
    expect(await readdir(other)).toEqual(['_BugReport.txt']);
    // Sem a pasta do Maxon (outra máquina, outro usuário): nada.
    expect(await trimBugReports(join(root, 'nowhere'))).toBe(0);

    // Abrindo espaço, os crashes saem antes de qualquer cena (aqui, já basta).
    await writeFile(join(crashes, '_BugReport_0.txt'), 'crash');
    const scene = await cachedScene('old', 30);
    const lines: string[] = [];
    let free = 5 * GB;
    const room = await makeRoom(6 * GB, {
      workDir: work,
      prefsRoot: prefs,
      free: async () => {
        free += GB / 2;
        return free;
      },
      log: (line) => lines.push(line),
    });
    expect(room).toBeGreaterThanOrEqual(6 * GB);
    expect(lines).toEqual(['deleted 1 old Cinema 4D crash report']);
    expect(existsSync(scene)).toBe(true);
  });

  it('knows where Cinema 4D keeps its preferences on each system', () => {
    expect(maxonPrefsRoot('win32', { APPDATA: 'C:\\Users\\leo\\AppData\\Roaming' }, 'C:\\Users\\leo')).toBe('C:\\Users\\leo\\AppData\\Roaming\\Maxon');
    expect(maxonPrefsRoot('win32', {}, 'C:\\Users\\leo')).toBe('C:\\Users\\leo\\AppData\\Roaming\\Maxon');
    expect(maxonPrefsRoot('darwin', {}, '/Users/leo')).toBe('/Users/leo/Library/Preferences/Maxon');
    expect(maxonPrefsRoot('linux', {}, '/root')).toBe('/root/.config/Maxon');
  });
});

describe('the everyday tidy', () => {
  it('deletes the leftovers and what nobody used for 3 days, and keeps the rest', async () => {
    const old = await cachedScene('old', 4);
    const recent = await cachedScene('recent', 1);
    const oldFrames = await framesDir(1, 5);
    const newFrames = await framesDir(2, 0);
    const heldOld = await cachedScene('held', 20);
    const broken = join(work, 'scenes', 'no-marker');
    await mkdir(broken, { recursive: true });
    const trash = join(work, 'out', 'job-9.trash-999999-1');
    await mkdir(trash, { recursive: true });
    const release = holdDir(heldOld);
    const lines: string[] = [];
    try {
      await tidy({ workDir: work, prefsRoot: null, log: (line) => lines.push(line) });
    } finally {
      release();
    }
    expect([old, oldFrames, broken, trash].map((dir) => existsSync(dir))).toEqual([false, false, false, false]);
    expect([recent, newFrames, heldOld].map((dir) => existsSync(dir))).toEqual([true, true, true]);
    expect(lines).toEqual(['deleted 4 cached scenes and frame folders not used for 3 days']);
  });

  it('keeps the partial copy this agent is making right now', async () => {
    const mine = join(work, 'scenes', `abc.partial-${process.pid}`);
    const download = join(work, 'scenes', `abc.partial-${process.pid}.download`);
    await mkdir(mine, { recursive: true });
    await mkdir(download, { recursive: true });
    await tidy({ workDir: work, prefsRoot: null });
    expect([mine, download].map((dir) => existsSync(dir))).toEqual([true, true]);
  });
});

describe('the jobs that did not fit', () => {
  it('are skipped for 30 minutes, then asked for again', () => {
    const jobs = new NoRoomJobs();
    jobs.add('job-9', 1000);
    jobs.add('job-10', 2000);
    expect(jobs.list(1000 + NO_ROOM_SKIP_MS - 1)).toEqual(['job-9', 'job-10']);
    expect(jobs.list(1000 + NO_ROOM_SKIP_MS)).toEqual(['job-10']);
    expect(jobs.list(2000 + NO_ROOM_SKIP_MS)).toEqual([]);
  });

  it('knows a full disk by its code or its words, also inside the cause', () => {
    expect(isNoSpace(Object.assign(new Error('write failed'), { code: 'ENOSPC' }))).toBe(true);
    expect(isNoSpace(new Error('Could not download the scene (ENOSPC: no space left on device, write).'))).toBe(true);
    expect(isNoSpace(new Error('outer', { cause: Object.assign(new Error('inner'), { code: 'ENOSPC' }) }))).toBe(true);
    expect(isNoSpace(new Error('ENOENT: no such file'))).toBe(false);
    expect(isNoSpace('ENOSPC')).toBe(false);
  });
});

describe('a scene from the bucket that does not fit', () => {
  function bucketJob(bytes: number): ClaimedTask['job'] {
    return { id: 'j9', number: 9, name: 'Loom', scene: { file: 'Loom.c4d', key: 'cenas/j9/Loom.zip', bytes, hash: null, url: 'https://bucket.example/cenas/j9/Loom.zip?sig=x' }, take: null, takeInName: false, c4dVersion: '2026.4' };
  }

  it('is refused BEFORE downloading: the zip, the same again extracted, and the reserve', async () => {
    let fetches = 0;
    const fetch = (async () => {
      fetches += 1;
      return new Response('never');
    }) as typeof globalThis.fetch;
    const error = await prepareScene(bucketJob(9 * GB), { workDir: work, allowLocalScenes: false, windows: false, fetch, free: async () => 15 * GB }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(NoSpaceError);
    expect((error as NoSpaceError).detail).toBe('needs 28.0 GB, 15.0 GB free');
    expect(fetches).toBe(0);
    // Nada ficou no cache, e a pasta da cena não ficou segura.
    expect(existsSync(join(work, 'scenes')) ? await readdir(join(work, 'scenes')) : []).toEqual([]);
    expect(await cacheEntries(work)).toEqual([]);
  });

  it('the disk that fills up in the middle of the download: the same refusal, without five tries', async () => {
    let fetches = 0;
    const fetch = (async () => {
      fetches += 1;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2, 3]));
          controller.error(Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }));
        },
      });
      return new Response(body, { status: 200 });
    }) as typeof globalThis.fetch;
    const error = await prepareScene(bucketJob(1000), { workDir: work, allowLocalScenes: false, windows: false, fetch, free: async () => 500 * GB }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(NoSpaceError);
    expect((error as NoSpaceError).detail).toBe('the disk filled up');
    expect(fetches).toBe(1);
    expect(await readdir(join(work, 'scenes'))).toEqual([]);
  });
});
