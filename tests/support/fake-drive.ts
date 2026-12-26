/**
 * UM GOOGLE DRIVE DE MENTIRA — um servidor HTTP com só as rotas que a entrega usa, para os testes e
 * para o teste de ponta a ponta (`npm run dev:drive`):
 *
 *   POST  /token                                   o `refresh_token` vira um token de acesso (com prazo)
 *   GET   /drive/v3/files?q=…                      a busca, com a gramática que a entrega usa (e as
 *                                                  aspas escapadas: um nome mal escapado é 400 aqui)
 *   GET   /drive/v3/files/<id>                     um arquivo (404 se não existe)
 *   POST  /drive/v3/files                          criar pasta
 *   POST  /upload/drive/v3/files?uploadType=resumable          abrir upload (arquivo novo)
 *   PATCH /upload/drive/v3/files/<id>?uploadType=resumable     abrir upload (revisão nova)
 *   PUT   <sessão>                                 um pedaço (`Content-Range: bytes a-b/total`) ou a
 *                                                  pergunta (`bytes *` e o total) → 308 + `Range`, ou
 *                                                  200 com o arquivo
 *
 * As falhas que a entrega precisa aguentar, ligadas por `control` (ou `POST /__fake/control`):
 *   dropAfterBytes  a conexão cai no meio de um pedaço depois de N bytes (o Drive guarda até o
 *                   múltiplo de 256 KB que recebeu) — uma vez;
 *   fail503         os próximos N pedaços respondem 503 sem guardar nada;
 *   partial         os próximos N pedaços guardam só metade (o Drive pode fazer isso) e respondem 308;
 *   expireSessions  toda sessão aberta passa a responder 404 (a sessão de uma semana que venceu);
 *   rejectRefresh   o `/token` responde `invalid_grant` (o token revogado).
 *
 * Os arquivos ficam no disco (`dataDir`), escritos pedaço a pedaço: o zip de 1 GB do teste de memória
 * não passa pela memória do Drive de mentira.
 */

import { createHash, randomBytes } from 'node:crypto';
import { closeSync, createReadStream, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, statSync, writeSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const FOLDER = 'application/vnd.google-apps.folder';
const UNIT = 256 * 1024;

export interface FakeDriveOptions {
  readonly port?: number;
  readonly dataDir?: string;
  readonly clientId?: string;
  readonly clientSecret?: string;
  readonly refreshToken?: string;
  readonly rootFolderId?: string;
  readonly tokenTtlSeconds?: number;
  readonly log?: (line: string) => void;
}

export interface FakeFile {
  readonly id: string;
  name: string;
  mimeType: string;
  parents: string[];
  trashed: boolean;
  size: number | null;
  md5: string | null;
  readonly createdTime: string;
  /** Quantas vezes o conteúdo foi trocado (1 = o primeiro upload). */
  revisions: number;
}

export interface FakeDriveControl {
  dropAfterBytes: number | null;
  fail503: number;
  partial: number;
  expireSessions: boolean;
  rejectRefresh: boolean;
}

interface Session {
  readonly id: string;
  readonly total: number;
  committed: number;
  readonly target: { readonly kind: 'create'; readonly name: string; readonly parents: string[]; readonly mimeType: string } | { readonly kind: 'replace'; readonly fileId: string };
  readonly path: string;
  fileId: string | null;
}

export interface FakeDriveStats {
  tokens: number;
  sessions: number;
  chunks: number;
  queries: number;
  bytesReceived: number;
  drops: number;
  failures503: number;
  partials: number;
  lists: Array<{ readonly q: string }>;
}

export interface FakeDrive {
  readonly url: string;
  readonly dataDir: string;
  readonly rootFolderId: string;
  readonly files: Map<string, FakeFile>;
  readonly control: FakeDriveControl;
  readonly stats: FakeDriveStats;
  /** O conteúdo de um arquivo (o zip). */
  fileBytes(id: string): Buffer;
  filePath(id: string): string;
  /** Os filhos de uma pasta (fora da lixeira). */
  children(parentId: string): FakeFile[];
  close(): Promise<void>;
}

class QueryError extends Error {}

/** A gramática que a entrega usa: cláusulas ligadas por `and`, textos entre aspas com `\'` e `\\`. */
export function parseDriveQuery(q: string): (file: FakeFile) => boolean {
  const tests: Array<(file: FakeFile) => boolean> = [];
  let i = 0;
  const space = (): void => {
    while (q[i] === ' ') i += 1;
  };
  const literal = (): string => {
    if (q[i] !== "'") throw new QueryError(`expected a quote at ${i}`);
    i += 1;
    let out = '';
    for (;;) {
      const ch = q[i];
      if (ch === undefined) throw new QueryError('unterminated string');
      if (ch === '\\') {
        const next = q[i + 1];
        if (next !== "'" && next !== '\\') throw new QueryError(`bad escape at ${i}`);
        out += next;
        i += 2;
        continue;
      }
      if (ch === "'") {
        i += 1;
        return out;
      }
      out += ch;
      i += 1;
    }
  };
  const word = (): string => {
    const match = /^[A-Za-z]+/u.exec(q.slice(i));
    if (match === null) throw new QueryError(`expected a word at ${i}`);
    i += match[0].length;
    return match[0];
  };
  for (;;) {
    space();
    if (q[i] === "'") {
      const id = literal();
      space();
      if (word() !== 'in') throw new QueryError('expected "in"');
      space();
      if (word() !== 'parents') throw new QueryError('expected "parents"');
      tests.push((file) => file.parents.includes(id));
    } else {
      const field = word();
      space();
      const op = q.startsWith('!=', i) ? '!=' : q[i] === '=' ? '=' : null;
      if (op === null) throw new QueryError(`expected = or != after ${field}`);
      i += op.length;
      space();
      if (field === 'trashed') {
        const value = word();
        if (value !== 'true' && value !== 'false') throw new QueryError('trashed needs true or false');
        const want = value === 'true';
        tests.push((file) => (op === '=' ? file.trashed === want : file.trashed !== want));
      } else if (field === 'name' || field === 'mimeType') {
        const value = literal();
        tests.push((file) => (op === '=' ? file[field] === value : file[field] !== value));
      } else {
        throw new QueryError(`unknown field ${field}`);
      }
    }
    space();
    if (i >= q.length) break;
    if (word() !== 'and') throw new QueryError(`expected "and" at ${i}`);
  }
  return (file) => tests.every((test) => test(file));
}

function fileJson(file: FakeFile): Record<string, unknown> {
  return {
    kind: 'drive#file',
    id: file.id,
    name: file.name,
    mimeType: file.mimeType,
    parents: file.parents,
    trashed: file.trashed,
    createdTime: file.createdTime,
    ...(file.size === null ? {} : { size: String(file.size) }),
    ...(file.md5 === null ? {} : { md5Checksum: file.md5 }),
  };
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=UTF-8', 'content-length': Buffer.byteLength(text), ...headers });
  res.end(text);
}

function driveError(res: ServerResponse, status: number, reason: string, message: string): void {
  sendJson(res, status, { error: { code: status, message, errors: [{ domain: 'global', reason, message }] } });
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const part of req) parts.push(part as Buffer);
  return Buffer.concat(parts);
}

function md5Of(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('md5');
    createReadStream(path)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject);
  });
}

export async function startFakeDrive(options: FakeDriveOptions = {}): Promise<FakeDrive> {
  const dataDir = options.dataDir ?? mkdtempSync(join(tmpdir(), 'fake-drive-'));
  mkdirSync(dataDir, { recursive: true });
  const clientId = options.clientId ?? 'fake-client.apps.googleusercontent.com';
  const clientSecret = options.clientSecret ?? 'fake-secret';
  const refreshToken = options.refreshToken ?? 'fake-refresh-token';
  const rootFolderId = options.rootFolderId ?? 'RendersRootFolder';
  const ttl = options.tokenTtlSeconds ?? 3600;
  const log = options.log ?? (() => undefined);

  const files = new Map<string, FakeFile>();
  const sessions = new Map<string, Session>();
  const tokens = new Map<string, number>();
  const control: FakeDriveControl = { dropAfterBytes: null, fail503: 0, partial: 0, expireSessions: false, rejectRefresh: false };
  const stats: FakeDriveStats = { tokens: 0, sessions: 0, chunks: 0, queries: 0, bytesReceived: 0, drops: 0, failures503: 0, partials: 0, lists: [] };
  let clock = 0;
  const created = (): string => new Date(Date.UTC(2026, 9, 13, 12, 0, 0) + (clock += 1000)).toISOString();
  const newId = (): string => randomBytes(12).toString('base64url');
  files.set(rootFolderId, { id: rootFolderId, name: 'Renders', mimeType: FOLDER, parents: ['root'], trashed: false, size: null, md5: null, createdTime: created(), revisions: 0 });
  let url = '';

  const authorized = (req: IncomingMessage): boolean => {
    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    const expires = tokens.get(token);
    return expires !== undefined && expires > Date.now();
  };

  async function finalize(session: Session): Promise<FakeFile> {
    const md5 = await md5Of(session.path);
    if (session.target.kind === 'create') {
      const file: FakeFile = { id: newId(), name: session.target.name, mimeType: session.target.mimeType, parents: session.target.parents, trashed: false, size: session.total, md5, createdTime: created(), revisions: 1 };
      renameSync(session.path, join(dataDir, file.id));
      files.set(file.id, file);
      session.fileId = file.id;
      return file;
    }
    const file = files.get(session.target.fileId);
    if (file === undefined) throw new Error('the file being replaced is gone');
    renameSync(session.path, join(dataDir, file.id));
    file.size = session.total;
    file.md5 = md5;
    file.revisions += 1;
    session.fileId = file.id;
    return file;
  }

  async function chunk(req: IncomingMessage, res: ServerResponse, session: Session): Promise<void> {
    const range = req.headers['content-range'] ?? '';
    const query = /^bytes \*\/(\d+)$/u.exec(range);
    if (query !== null) {
      stats.queries += 1;
      await readBody(req);
      if (Number(query[1]) !== session.total) return driveError(res, 400, 'invalid', 'The total does not match the session.');
      if (session.fileId !== null) return sendJson(res, 200, fileJson(files.get(session.fileId) as FakeFile));
      res.writeHead(308, session.committed > 0 ? { range: `bytes=0-${session.committed - 1}`, 'content-length': 0 } : { 'content-length': 0 });
      res.end();
      return;
    }
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/u.exec(range);
    if (match === null) return driveError(res, 400, 'invalid', `Bad Content-Range "${range}".`);
    const start = Number(match[1]);
    const end = Number(match[2]);
    if (Number(match[3]) !== session.total || end >= session.total || end < start) return driveError(res, 400, 'invalid', 'The range does not match the session.');
    if (start > session.committed) return driveError(res, 400, 'invalid', `The piece starts at ${start}, but only ${session.committed} bytes are here.`);
    stats.chunks += 1;

    if (control.fail503 > 0) {
      control.fail503 -= 1;
      stats.failures503 += 1;
      await readBody(req);
      return driveError(res, 503, 'backendError', 'Service Unavailable (fake).');
    }
    const partial = control.partial > 0;
    if (partial) control.partial -= 1;

    const fd = openSync(session.path, 'r+');
    let position = start;
    let dropped = false;
    try {
      for await (const raw of req) {
        let piece = raw as Buffer;
        stats.bytesReceived += piece.length;
        if (control.dropAfterBytes !== null) {
          control.dropAfterBytes -= piece.length;
          if (control.dropAfterBytes <= 0) {
            // A rede cai: o que chegou até aqui é escrito, e o Drive guarda até o múltiplo de 256 KB.
            piece = piece.subarray(0, Math.max(0, piece.length + control.dropAfterBytes));
            dropped = true;
          }
        }
        // O que já estava guardado (o pedaço repetido depois de uma queda) não é escrito de novo.
        const skip = Math.max(0, session.committed - position);
        if (skip < piece.length) writeSync(fd, piece, skip, piece.length - skip, position + skip);
        position += piece.length;
        if (dropped) {
          control.dropAfterBytes = null;
          stats.drops += 1;
          session.committed = Math.max(session.committed, Math.min(Math.floor(position / UNIT) * UNIT, session.total));
          log(`drop: the connection was cut at byte ${position}; kept ${session.committed}`);
          req.socket.destroy();
          break;
        }
      }
    } catch (error) {
      if (!dropped) throw error;
    } finally {
      closeSync(fd);
    }
    if (dropped) return;
    if (position !== end + 1) return driveError(res, 400, 'invalid', `Got ${position - start} bytes for a ${end - start + 1}-byte piece.`);
    if (partial) {
      stats.partials += 1;
      const half = start + Math.floor((end + 1 - start) / 2 / UNIT) * UNIT;
      session.committed = Math.max(session.committed, half);
    } else {
      session.committed = Math.max(session.committed, end + 1);
    }
    if (session.committed === session.total) {
      const file = await finalize(session);
      return sendJson(res, 200, fileJson(file));
    }
    res.writeHead(308, { range: `bytes=0-${session.committed - 1}`, 'content-length': 0 });
    res.end();
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const parsed = new URL(req.url ?? '/', 'http://fake');
    const path = parsed.pathname;
    const method = req.method ?? 'GET';

    if (path === '/__fake/control' && method === 'POST') {
      Object.assign(control, JSON.parse((await readBody(req)).toString('utf8') || '{}') as Partial<FakeDriveControl>);
      return sendJson(res, 200, control);
    }
    if (path === '/__fake/files' && method === 'GET') return sendJson(res, 200, { files: [...files.values()], stats: { ...stats, lists: stats.lists.length } });
    if (path === '/__fake/trash' && method === 'POST') {
      const { id } = JSON.parse((await readBody(req)).toString('utf8')) as { id: string };
      const file = files.get(id);
      if (file !== undefined) file.trashed = true;
      return sendJson(res, 200, { ok: file !== undefined });
    }

    if (path === '/token' && method === 'POST') {
      const form = new URLSearchParams((await readBody(req)).toString('utf8'));
      const valid = form.get('grant_type') === 'refresh_token' && form.get('client_id') === clientId && form.get('client_secret') === clientSecret && form.get('refresh_token') === refreshToken;
      if (!valid || control.rejectRefresh) return sendJson(res, 400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
      stats.tokens += 1;
      const token = `ya29.fake-${randomBytes(16).toString('hex')}`;
      tokens.set(token, Date.now() + ttl * 1000);
      return sendJson(res, 200, { access_token: token, expires_in: ttl, scope: 'https://www.googleapis.com/auth/drive', token_type: 'Bearer' });
    }

    // A sessão do upload (o PUT): a sessão vale por si (o Drive aceita sem o cabeçalho de autorização).
    const uploadId = parsed.searchParams.get('upload_id');
    if (method === 'PUT' && path.startsWith('/upload/drive/v3/files') && uploadId !== null) {
      const session = sessions.get(uploadId);
      if (session === undefined || control.expireSessions) {
        await readBody(req).catch(() => undefined);
        return driveError(res, 404, 'notFound', 'Upload session not found (fake).');
      }
      return chunk(req, res, session);
    }

    if (!authorized(req)) {
      await readBody(req).catch(() => undefined);
      return driveError(res, 401, 'authError', 'Invalid Credentials');
    }

    if (method === 'GET' && path === '/drive/v3/files') {
      const q = parsed.searchParams.get('q') ?? '';
      stats.lists.push({ q });
      let test: (file: FakeFile) => boolean;
      try {
        test = parseDriveQuery(q);
      } catch (error) {
        return driveError(res, 400, 'invalid', `Invalid Value (q: ${(error as Error).message})`);
      }
      const found = [...files.values()].filter(test).sort((a, b) => a.createdTime.localeCompare(b.createdTime));
      return sendJson(res, 200, { kind: 'drive#fileList', files: found.map(fileJson) });
    }
    const one = /^\/drive\/v3\/files\/([^/]+)$/u.exec(path);
    if (method === 'GET' && one !== null) {
      const file = files.get(decodeURIComponent(one[1] as string));
      return file === undefined ? driveError(res, 404, 'notFound', `File not found: ${one[1]}.`) : sendJson(res, 200, fileJson(file));
    }
    if (method === 'POST' && path === '/drive/v3/files') {
      const body = JSON.parse((await readBody(req)).toString('utf8')) as { name?: string; mimeType?: string; parents?: string[] };
      const parent = files.get(body.parents?.[0] ?? '');
      if (parent === undefined || parent.mimeType !== FOLDER) return driveError(res, 404, 'notFound', 'File not found: parent.');
      const file: FakeFile = { id: newId(), name: body.name ?? 'Untitled', mimeType: body.mimeType ?? 'application/octet-stream', parents: [parent.id], trashed: false, size: null, md5: null, createdTime: created(), revisions: 0 };
      files.set(file.id, file);
      return sendJson(res, 200, fileJson(file));
    }
    const replace = /^\/upload\/drive\/v3\/files\/([^/]+)$/u.exec(path);
    if ((method === 'POST' && path === '/upload/drive/v3/files') || (method === 'PATCH' && replace !== null)) {
      if (parsed.searchParams.get('uploadType') !== 'resumable') return driveError(res, 400, 'invalid', 'Only resumable uploads here.');
      const total = Number(req.headers['x-upload-content-length']);
      if (!Number.isSafeInteger(total) || total <= 0) return driveError(res, 400, 'invalid', 'X-Upload-Content-Length is required.');
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}') as { name?: string; mimeType?: string; parents?: string[] };
      let target: Session['target'];
      if (replace !== null) {
        const file = files.get(decodeURIComponent(replace[1] as string));
        if (file === undefined || file.trashed) return driveError(res, 404, 'notFound', 'File not found.');
        target = { kind: 'replace', fileId: file.id };
      } else {
        const parent = files.get(body.parents?.[0] ?? '');
        if (parent === undefined || parent.mimeType !== FOLDER) return driveError(res, 404, 'notFound', 'File not found: parent.');
        target = { kind: 'create', name: body.name ?? 'Untitled', parents: [parent.id], mimeType: body.mimeType ?? 'application/octet-stream' };
      }
      const id = randomBytes(18).toString('base64url');
      const sessionPath = join(dataDir, `session-${id}.part`);
      closeSync(openSync(sessionPath, 'w'));
      sessions.set(id, { id, total, committed: 0, target, path: sessionPath, fileId: null });
      stats.sessions += 1;
      res.writeHead(200, { location: `${url}/upload/drive/v3/files?uploadType=resumable&upload_id=${id}`, 'content-length': 0 });
      res.end();
      return;
    }
    return driveError(res, 404, 'notFound', `No route ${method} ${path} (fake).`);
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      log(`fake drive error: ${(error as Error).message}`);
      if (!res.headersSent) driveError(res, 500, 'backendError', 'Fake Drive failed.');
      else res.destroy();
    });
  });
  // Pedaços de 64 MB podem levar tempo: sem o limite padrão do Node para o pedido inteiro.
  server.requestTimeout = 0;
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    url,
    dataDir,
    rootFolderId,
    files,
    control,
    stats,
    fileBytes: (id) => readFileSync(join(dataDir, id)),
    filePath: (id) => join(dataDir, id),
    children: (parentId) => [...files.values()].filter((file) => file.parents.includes(parentId) && !file.trashed),
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
        if (options.dataDir === undefined) rmSync(dataDir, { recursive: true, force: true });
      }),
  };
}

/** O tamanho de um arquivo guardado (o teste confere sem ler 1 GB para a memória). */
export function fakeFileSize(drive: FakeDrive, id: string): number {
  return statSync(drive.filePath(id)).size;
}
