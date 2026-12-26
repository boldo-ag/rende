/**
 * O DISCO DA MÁQUINA (0.12.0) — em 14/10/2026 o C: da TOWER-02 encheu: a cena de 9 GB do job #9
 * não coube, o probe falhou três vezes (cada vez baixando de novo, com o disco cheio) e o job ficou
 * FAILED; com o disco cheio, três blocos de outro job caíram no meio. Por trás, duas pilhas que
 * ninguém apagava: o cache do agente (cada cena baixada e cada frame renderizado ficavam para sempre)
 * e os relatórios de crash do C4D (`_bugreports`, 334 GB na torre).
 *
 *   - QUANTO CABE: `freeBytes`, o `statfs` da pasta de trabalho (`null` quando o sistema não diz: aí
 *     o agente baixa como antes, e o ENOSPC no meio vira a mesma "cena que não coube").
 *   - QUANTO A CENA PEDE: antes de baixar, o zip mais o mesmo tanto extraído (o mínimo: o que sai do
 *     zip nunca é menor que ele) mais a folga; com o zip baixado, o tamanho de dentro dele (o
 *     diretório central) mais a folga. A folga (`DISK_RESERVE_BYTES`) é dos frames da tarefa, do
 *     cache do Redshift e do resto da máquina.
 *   - ABRIR ESPAÇO (`makeRoom`): os relatórios de crash do C4D (ficam os mais novos), as cópias pela
 *     metade de um agente que morreu, e o cache que nenhuma tarefa deste agente usa agora (cenas e
 *     pastas de frames), do usado há mais tempo para o mais recente, até caber.
 *   - A ARRUMAÇÃO DE SEMPRE (`tidy`, quando o agente liga e depois de cada tarefa): o mesmo, mas só
 *     o que ninguém usa há `IDLE_DAYS` dias.
 *   - NÃO COUBE: a tarefa volta para a fila sem contar falha (`release` com `no-space`), o job entra
 *     na lista de pulos deste agente (`NoRoomJobs`, que o `claim` leva) por `NO_ROOM_SKIP_MS`, e outra
 *     máquina pega. A linha do tempo do job diz qual máquina não tinha espaço e quanto faltava.
 *
 * EM USO: cada tarefa segura as pastas dela (`holdDir`: a cena no cache, a pasta de frames do job)
 * enquanto roda, e nada segurado é apagado. A pasta sai do lugar com um `rename` antes do `rm`: o que
 * o Windows não deixa mover (um arquivo aberto) fica.
 */

import { readdir, rename, rm, stat, statfs, utimes } from 'node:fs/promises';
import { join, posix, win32 } from 'node:path';

import type { Platform } from './config';

const GIB = 1024 ** 3;

/** A folga além da cena: os frames da tarefa, o cache do Redshift e o resto da máquina. */
export const DISK_RESERVE_BYTES = 10 * GIB;

/** O cache que ninguém usa há tanto tempo sai na arrumação de sempre. */
export const IDLE_DAYS = 3;

/** Quantos relatórios de crash do C4D ficam em cada `_bugreports` (os mais novos). */
export const KEEP_BUG_REPORTS = 3;

/** Por quanto tempo o agente pede para pular um job cuja cena não coube. */
export const NO_ROOM_SKIP_MS = 30 * 60 * 1000;

/** A pasta da cena (`scenes/<id>`) diz que está pronta com este arquivo (`scene.ts`). */
export const SCENE_READY_MARKER = '.rende-scene.json';

/** A cena não cabe no disco desta máquina, nem depois de apagar o que dava. */
export class NoSpaceError extends Error {
  constructor(
    message: string,
    /** "needs 28.4 GB, 8.1 GB free": vai para a linha do tempo do job. */
    readonly detail: string,
  ) {
    super(message);
    this.name = 'NoSpaceError';
  }
}

/** `12.3 GB` (GiB, como o Windows mostra). */
export function formatBytes(bytes: number): string {
  return `${(bytes / GIB).toFixed(1)} GB`;
}

/** O erro é de disco cheio (o ENOSPC do Node e do Bun, direto ou na causa). */
export function isNoSpace(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = (current as { cause?: unknown }).cause) {
    if ((current as NodeJS.ErrnoException).code === 'ENOSPC' || /\bENOSPC\b/u.test(current.message)) return true;
  }
  return false;
}

export type FreeBytes = (dir: string) => Promise<number | null>;

/** O espaço livre no disco da pasta, para quem não é administrador; `null` se o sistema não diz. */
export const freeBytes: FreeBytes = async (dir) => {
  try {
    const info = await statfs(dir);
    const free = Number(info.bavail) * Number(info.bsize);
    return Number.isFinite(free) && free >= 0 ? free : null;
  } catch {
    return null;
  }
};

/** O que a cena pede ANTES de baixar: o arquivo, o mesmo tanto extraído (se for zip) e a folga. */
export function downloadNeed(bytes: number, zip: boolean): number {
  return bytes * (zip ? 2 : 1) + DISK_RESERVE_BYTES;
}

// ─────────────────────────────── Em uso ───────────────────────────────

const held = new Map<string, number>();

/** A tarefa usa a pasta até chamar a função devolvida (uma vez só conta). */
export function holdDir(path: string): () => void {
  held.set(path, (held.get(path) ?? 0) + 1);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const left = (held.get(path) ?? 1) - 1;
    if (left > 0) held.set(path, left);
    else held.delete(path);
  };
}

export function isHeld(path: string): boolean {
  return held.has(path);
}

/** Marca a pasta (ou o arquivo) como usada agora: é a hora que decide quem sai primeiro. */
export async function touch(path: string): Promise<void> {
  const now = new Date();
  await utimes(path, now, now).catch(() => undefined);
}

let trashCount = 0;

/**
 * Apaga a pasta se ninguém a segura. Ela sai do lugar primeiro (`rename`): quem chegar depois não acha
 * meia pasta, e o que o Windows não deixa mover (um arquivo aberto) fica onde está.
 */
export async function removeDir(path: string): Promise<boolean> {
  if (isHeld(path)) return false;
  trashCount += 1;
  const trash = `${path}.trash-${process.pid}-${trashCount}`;
  try {
    await rename(path, trash);
  } catch {
    return false;
  }
  await rm(trash, { recursive: true, force: true }).catch(() => undefined);
  return true;
}

// ─────────────────────────────── O cache ───────────────────────────────

export interface CacheEntry {
  readonly path: string;
  /** `stale`: cópia pela metade, ou lixo de um agente que morreu — sai primeiro. */
  readonly kind: 'stale' | 'scene' | 'frames';
  /** Quando foi usada pela última vez (ms). */
  readonly usedAt: number;
}

async function mtimeOf(path: string): Promise<number | null> {
  try {
    return (await stat(path)).mtimeMs;
  } catch {
    return null;
  }
}

async function dirsIn(path: string): Promise<string[]> {
  try {
    return (await readdir(path, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    return [];
  }
}

/** A cópia pela metade (`<id>.partial-<pid>`, `….download`) ou a lixeira (`.trash-<pid>-<n>`) de quem é. */
function leftoverPid(name: string): number | null {
  const match = /\.(?:partial|trash)-(\d+)/u.exec(name);
  return match === null ? null : Number(match[1]);
}

/** O cache do agente: as cenas (`scenes/`) e as pastas de frames dos jobs (`out/`). Nada segurado. */
export async function cacheEntries(workDir: string): Promise<CacheEntry[]> {
  const entries: CacheEntry[] = [];
  const scenes = join(workDir, 'scenes');
  for (const name of await dirsIn(scenes)) {
    const path = join(scenes, name);
    if (isHeld(path)) continue;
    const pid = leftoverPid(name);
    // A cópia em andamento NESTE agente (o lado de probe e as pistas baixam ao mesmo tempo) fica.
    if (pid === process.pid && name.includes('.partial-')) continue;
    if (pid !== null) {
      entries.push({ path, kind: 'stale', usedAt: 0 });
      continue;
    }
    const usedAt = await mtimeOf(join(path, SCENE_READY_MARKER));
    entries.push(usedAt === null ? { path, kind: 'stale', usedAt: 0 } : { path, kind: 'scene', usedAt });
  }
  const out = join(workDir, 'out');
  for (const name of await dirsIn(out)) {
    const path = join(out, name);
    if (isHeld(path)) continue;
    if (leftoverPid(name) !== null) entries.push({ path, kind: 'stale', usedAt: 0 });
    else entries.push({ path, kind: 'frames', usedAt: (await mtimeOf(path)) ?? 0 });
  }
  return entries.sort((a, b) => a.usedAt - b.usedAt);
}

// ─────────────────────────────── Os crashes do C4D ───────────────────────────────

/** Onde o C4D guarda as preferências (uma pasta por versão e executável, cada uma com `_bugreports`). */
export function maxonPrefsRoot(platform: Platform, env: Readonly<Record<string, string | undefined>>, home: string): string {
  if (platform === 'win32') return win32.join(env['APPDATA'] ?? win32.join(home, 'AppData', 'Roaming'), 'Maxon');
  if (platform === 'darwin') return posix.join(home, 'Library', 'Preferences', 'Maxon');
  return posix.join(home, '.config', 'Maxon');
}

/** Apaga os relatórios de crash do C4D, menos os `keep` mais novos de cada `_bugreports`. Devolve quantos saíram. */
export async function trimBugReports(prefsRoot: string, keep = KEEP_BUG_REPORTS): Promise<number> {
  let removed = 0;
  for (const name of await dirsIn(prefsRoot)) {
    const reports = join(prefsRoot, name, '_bugreports');
    let items: { path: string; at: number }[];
    try {
      const names = await readdir(reports);
      items = (await Promise.all(names.map(async (item) => ({ path: join(reports, item), at: (await mtimeOf(join(reports, item))) ?? 0 })))).sort((a, b) => b.at - a.at);
    } catch {
      continue;
    }
    for (const item of items.slice(keep)) {
      try {
        await rm(item.path, { recursive: true, force: true });
        removed += 1;
      } catch {
        // Aberto agora (o C4D escrevendo o crash): fica para a próxima.
      }
    }
  }
  return removed;
}

// ─────────────────────────────── Abrir espaço ───────────────────────────────

export interface RoomOptions {
  readonly workDir: string;
  /** A pasta de preferências do C4D (`maxonPrefsRoot`); `null`: não mexe nos crashes. */
  readonly prefsRoot: string | null;
  readonly free?: FreeBytes;
  readonly log?: (line: string) => void;
}

/**
 * Abre espaço até o disco da pasta de trabalho ter `need` bytes livres: os crashes do C4D, depois o
 * cache sem uso, do mais antigo para o mais novo. Devolve o espaço livre no fim (`null`: o sistema
 * não diz quanto há, e nada foi apagado).
 */
export async function makeRoom(need: number, options: RoomOptions): Promise<number | null> {
  const free = options.free ?? freeBytes;
  let now = await free(options.workDir);
  if (now === null || now >= need) return now;
  if (options.prefsRoot !== null) {
    const reports = await trimBugReports(options.prefsRoot);
    if (reports > 0) {
      options.log?.(`deleted ${reports} old Cinema 4D crash report${reports === 1 ? '' : 's'}`);
      now = (await free(options.workDir)) ?? now;
      if (now >= need) return now;
    }
  }
  for (const entry of await cacheEntries(options.workDir)) {
    if (!(await removeDir(entry.path))) continue;
    now = (await free(options.workDir)) ?? now;
    options.log?.(`deleted ${entry.kind === 'scene' ? 'the cached scene' : entry.kind === 'frames' ? 'the old frames' : 'the leftover'} ${entry.path} (${formatBytes(now)} free now)`);
    if (now >= need) return now;
  }
  return now;
}

/** `makeRoom`, e a cena que mesmo assim não cabe vira `NoSpaceError`. */
export async function ensureRoom(need: number, what: string, options: RoomOptions): Promise<void> {
  const free = await makeRoom(need, options);
  if (free === null || free >= need) return;
  const detail = `needs ${formatBytes(need)}, ${formatBytes(free)} free`;
  throw new NoSpaceError(`Not enough disk space on this machine for ${what}: it ${detail} in ${options.workDir}, even after deleting the agent's old files.`, detail);
}

/** A arrumação de sempre: as sobras, o cache sem uso há `IDLE_DAYS` dias e os crashes velhos do C4D. */
export async function tidy(options: RoomOptions, nowMs = Date.now()): Promise<void> {
  const before = nowMs - IDLE_DAYS * 24 * 60 * 60 * 1000;
  let removed = 0;
  for (const entry of await cacheEntries(options.workDir)) {
    if (entry.kind !== 'stale' && entry.usedAt > before) continue;
    if (await removeDir(entry.path)) removed += 1;
  }
  if (removed > 0) options.log?.(`deleted ${removed} cached scene${removed === 1 ? '' : 's'} and frame folder${removed === 1 ? '' : 's'} not used for ${IDLE_DAYS} days`);
  if (options.prefsRoot !== null) {
    const reports = await trimBugReports(options.prefsRoot);
    if (reports > 0) options.log?.(`deleted ${reports} old Cinema 4D crash report${reports === 1 ? '' : 's'}`);
  }
}

/**
 * "Clean cache" (marco 9): apaga todo o cache que nenhuma tarefa usa agora (cenas e pastas de frames) e
 * os crashes velhos do C4D. Devolve quantas coisas saíram e quanto o disco ganhou (pelo espaço livre
 * antes e depois; `null` quando o sistema não diz).
 */
export async function cleanCache(options: RoomOptions): Promise<{ readonly removed: number; readonly freedBytes: number | null }> {
  const free = options.free ?? freeBytes;
  const before = await free(options.workDir);
  let removed = 0;
  for (const entry of await cacheEntries(options.workDir)) {
    if (await removeDir(entry.path)) removed += 1;
  }
  if (options.prefsRoot !== null) removed += await trimBugReports(options.prefsRoot);
  const after = await free(options.workDir);
  return { removed, freedBytes: before === null || after === null ? null : Math.max(0, after - before) };
}

// ─────────────────────────────── Os jobs que não couberam ───────────────────────────────

/** Os jobs cuja cena não coube aqui: o `claim` pede para pular cada um por `NO_ROOM_SKIP_MS`. */
export class NoRoomJobs {
  private readonly until = new Map<string, number>();

  add(jobId: string, nowMs = Date.now()): void {
    this.until.set(jobId, nowMs + NO_ROOM_SKIP_MS);
  }

  list(nowMs = Date.now()): string[] {
    for (const [jobId, until] of this.until) if (until <= nowMs) this.until.delete(jobId);
    return [...this.until.keys()];
  }
}

