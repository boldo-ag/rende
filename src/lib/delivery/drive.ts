/**
 * O GOOGLE DRIVE, pela API REST v3 com `fetch` — só as chamadas que a entrega usa:
 *
 *   POST  oauth2.googleapis.com/token                    o token de acesso, a partir do `refresh_token`
 *   GET   drive/v3/files?q=…                             achar a pasta (ou o zip) pelo nome, dentro da mãe
 *   POST  drive/v3/files                                 criar a pasta
 *   GET   drive/v3/files/<id>                            conferir (existe, fora da lixeira, o tamanho)
 *   POST  upload/drive/v3/files?uploadType=resumable     abrir o upload de um arquivo novo
 *   PATCH upload/drive/v3/files/<id>?uploadType=…        abrir o upload de uma revisão nova do mesmo arquivo
 *   PUT   <sessão>                                       um pedaço (`Content-Range`), ou a pergunta
 *                                                        "até onde chegou?" (o `*` no lugar do intervalo) → 308 + `Range`
 *
 * POR QUE NÃO O `googleapis`: são sete chamadas, e o pacote tem dezenas de MB e centenas de APIs. Com
 * `fetch` o upload retomável fica na nossa mão — os pedaços, a pergunta depois da falha, o 308 —, que
 * é justamente o que a entrega precisa controlar.
 *
 * A CONTA: a mesma "installed app" OAuth de hoje (`credentials.json` + `token.json` da
 * `farm@example.com`, escopo `drive` inteiro). O token de acesso vive na memória e é renovado 5 min
 * antes de vencer (ou num 401). NADA de token vai para log ou erro: as frases dizem só o código do
 * Google (`invalid_grant`), e a sessão do upload (que vale como senha por uma semana) sai do log
 * sem o `upload_id` (`redactSession`).
 *
 * OS ERROS viram `DriveError` com um `kind` — é ele que decide o que a entrega faz depois
 * (`src/lib/delivery/state.ts`): `auth` e `config` esperam alguém consertar a conta (sem gastar
 * tentativa); `quota` espera uma hora; `rate`, `server` e `network` tentam de novo.
 */

/** O que fazer com a falha (a tabela mora em `state.ts`). */
export type DriveErrorKind = 'auth' | 'config' | 'quota' | 'rate' | 'server' | 'network' | 'notFound' | 'gone' | 'client' | 'stopped';

export class DriveError extends Error {
  override readonly name = 'DriveError';
  readonly kind: DriveErrorKind;
  readonly status: number | null;
  readonly reason: string | null;

  constructor(kind: DriveErrorKind, message: string, options: { readonly status?: number | null; readonly reason?: string | null; readonly cause?: unknown } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.kind = kind;
    this.status = options.status ?? null;
    this.reason = options.reason ?? null;
  }
}

export const FOLDER_MIME = 'application/vnd.google-apps.folder';
export const ZIP_MIME = 'application/zip';

/** Os endereços do Google. `DRIVE_API_URL` troca os dois (o Drive de mentira, só em localhost). */
export const GOOGLE_API_URL = 'https://www.googleapis.com';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';

/** A conta e os endereços (sem arquivo: quem lê os arquivos é `config.ts`). */
export interface DriveAccount {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly refreshToken: string;
  readonly apiUrl: string;
  readonly tokenUrl: string;
}

/** Um arquivo (ou pasta) do Drive, como a entrega precisa. */
export interface DriveFile {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly trashed: boolean;
  readonly parents: readonly string[];
  /** Pasta não tem. O Drive manda como texto (int64). */
  readonly size: number | null;
  readonly md5Checksum: string | null;
}

/** O fim de um PUT na sessão: o Drive guardou até `committed`, ou o arquivo ficou pronto. */
export type ChunkResult = { readonly kind: 'incomplete'; readonly committed: number } | { readonly kind: 'complete'; readonly file: DriveFile };

/** Os campos que toda leitura de arquivo pede. */
const FILE_FIELDS = 'id,name,mimeType,trashed,parents,size,md5Checksum';

/** Quanto esperar uma chamada curta (metadados) e um pedaço do upload. */
const META_TIMEOUT_MS = 60_000;
const CHUNK_TIMEOUT_MS = 15 * 60_000;

/** Renova o token antes de ele vencer. */
const TOKEN_MARGIN_MS = 5 * 60_000;

/** As razões do 403 que são cota do dia ou espaço (espera longa) e as que são ritmo (espera curta). */
const QUOTA_REASONS = new Set(['dailyLimitExceeded', 'storageQuotaExceeded', 'quotaExceeded', 'uploadLimitExceeded', 'dailyLimitExceededUnreg', 'teamDriveFileLimitExceeded', 'numChildrenInNonRootLimitExceeded']);
const RATE_REASONS = new Set(['userRateLimitExceeded', 'rateLimitExceeded', 'sharingRateLimitExceeded', 'backendError', 'internalError']);

/** A sessão sem o `upload_id` (o que a faz valer): para o log. */
export function redactSession(url: string): string {
  return url.replace(/(upload_id=)[^&]+/u, '$1[redacted]');
}

/** O `http://` só vale para esta máquina (o Drive de mentira); fora dela, `https://`. */
export function isAllowedDriveUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:') return true;
    return parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
  } catch {
    return false;
  }
}

function asFile(raw: unknown): DriveFile {
  const value = (raw ?? {}) as Record<string, unknown>;
  const id = value['id'];
  if (typeof id !== 'string' || id === '') throw new DriveError('server', 'Drive answered without a file id.');
  const size = value['size'];
  const parsedSize = typeof size === 'string' || typeof size === 'number' ? Number(size) : Number.NaN;
  return {
    id,
    name: typeof value['name'] === 'string' ? value['name'] : '',
    mimeType: typeof value['mimeType'] === 'string' ? value['mimeType'] : '',
    trashed: value['trashed'] === true,
    parents: Array.isArray(value['parents']) ? value['parents'].filter((parent): parent is string => typeof parent === 'string') : [],
    size: Number.isSafeInteger(parsedSize) ? parsedSize : null,
    md5Checksum: typeof value['md5Checksum'] === 'string' ? value['md5Checksum'] : null,
  };
}

/** O `{ error: { code, message, errors: [{ reason }] } }` do Drive, em `DriveError`. */
async function errorFrom(response: Response, what: string): Promise<DriveError> {
  const text = await response.text().catch(() => '');
  let message = '';
  let reason: string | null = null;
  try {
    const body = JSON.parse(text) as { error?: { message?: unknown; errors?: Array<{ reason?: unknown }>; status?: unknown } | string; error_description?: unknown };
    if (typeof body.error === 'object' && body.error !== null) {
      message = typeof body.error.message === 'string' ? body.error.message : '';
      const first = body.error.errors?.[0]?.reason;
      reason = typeof first === 'string' ? first : typeof body.error.status === 'string' ? body.error.status : null;
    }
  } catch {
    message = text.slice(0, 200);
  }
  const status = response.status;
  const said = `${what}: Drive answered ${status}${reason === null ? '' : ` ${reason}`}${message === '' ? '' : ` (${message.slice(0, 300)})`}`;
  if (status === 401) return new DriveError('auth', said, { status, reason });
  if (status === 429) return new DriveError('rate', said, { status, reason });
  if (status === 403) {
    if (reason !== null && QUOTA_REASONS.has(reason)) return new DriveError('quota', said, { status, reason });
    if (reason !== null && RATE_REASONS.has(reason)) return new DriveError('rate', said, { status, reason });
    return new DriveError('config', said, { status, reason });
  }
  if (status === 404) return new DriveError('notFound', said, { status, reason });
  if (status === 410) return new DriveError('gone', said, { status, reason });
  if (status >= 500) return new DriveError('server', said, { status, reason });
  return new DriveError('client', said, { status, reason });
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(new DriveError('stopped', 'Stopped.'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new DriveError('stopped', 'Stopped.'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Uma chamada que pode ser repetida sem efeito (ler, perguntar): até 4 tentativas, 1 s a 8 s. */
const IDEMPOTENT_TRIES = 4;

export interface DriveClientOptions {
  readonly fetch?: typeof fetch;
  /** Parar tudo (o worker saindo): as chamadas em voo são abortadas e viram `stopped`. */
  readonly signal?: AbortSignal;
  /** O relógio do token (o teste o adianta). */
  readonly now?: () => number;
  /** A espera entre tentativas (o teste a encurta). */
  readonly retryDelayMs?: (attempt: number) => number;
}

export class DriveClient {
  readonly #account: DriveAccount;
  readonly #fetch: typeof fetch;
  readonly #signal: AbortSignal | undefined;
  readonly #now: () => number;
  readonly #retryDelay: (attempt: number) => number;
  #token: { readonly value: string; readonly expiresAt: number } | null = null;
  #refreshing: Promise<string> | null = null;

  constructor(account: DriveAccount, options: DriveClientOptions = {}) {
    if (!isAllowedDriveUrl(account.apiUrl) || !isAllowedDriveUrl(account.tokenUrl)) {
      throw new DriveError('config', 'The Drive address has to be https:// (http:// only for this machine).');
    }
    this.#account = account;
    this.#fetch = options.fetch ?? fetch;
    this.#signal = options.signal;
    this.#now = options.now ?? Date.now;
    this.#retryDelay = options.retryDelayMs ?? ((attempt) => Math.min(8_000, 1_000 * 2 ** (attempt - 1)));
  }

  // ─────────────────────────────── O token ───────────────────────────────

  /** O token de acesso, renovado quando falta pouco para vencer (ou quando `force`). */
  async accessToken(force = false): Promise<string> {
    if (!force && this.#token !== null && this.#token.expiresAt - TOKEN_MARGIN_MS > this.#now()) return this.#token.value;
    this.#refreshing ??= this.#refresh().finally(() => {
      this.#refreshing = null;
    });
    return this.#refreshing;
  }

  async #refresh(): Promise<string> {
    const body = new URLSearchParams({
      client_id: this.#account.clientId,
      client_secret: this.#account.clientSecret,
      refresh_token: this.#account.refreshToken,
      grant_type: 'refresh_token',
    });
    for (let attempt = 1; ; attempt += 1) {
      let response: Response;
      try {
        response = await this.#fetch(this.#account.tokenUrl, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body, signal: this.#timeout(META_TIMEOUT_MS) });
      } catch (error) {
        if (this.#signal?.aborted === true) throw new DriveError('stopped', 'Stopped.', { cause: error });
        if (attempt >= IDEMPOTENT_TRIES) throw new DriveError('network', `Could not reach Google to sign in (${messageOf(error)}).`, { cause: error });
        await sleep(this.#retryDelay(attempt), this.#signal);
        continue;
      }
      const text = await response.text().catch(() => '');
      if (response.ok) {
        const parsed = (JSON.parse(text) ?? {}) as { access_token?: unknown; expires_in?: unknown };
        if (typeof parsed.access_token !== 'string' || parsed.access_token === '') throw new DriveError('auth', 'Google signed in without an access token.');
        const seconds = typeof parsed.expires_in === 'number' && parsed.expires_in > 0 ? parsed.expires_in : 3600;
        this.#token = { value: parsed.access_token, expiresAt: this.#now() + seconds * 1000 };
        return parsed.access_token;
      }
      // Só o código e a frase do Google: o corpo do pedido (com o segredo) nunca entra na frase.
      let code = '';
      let description = '';
      try {
        const error = JSON.parse(text) as { error?: unknown; error_description?: unknown };
        code = typeof error.error === 'string' ? error.error : '';
        description = typeof error.error_description === 'string' ? error.error_description : '';
      } catch {
        // Sem JSON, fica o status.
      }
      if (response.status >= 500 && attempt < IDEMPOTENT_TRIES) {
        await sleep(this.#retryDelay(attempt), this.#signal);
        continue;
      }
      const said = `Drive sign-in failed: Google answered ${response.status}${code === '' ? '' : ` ${code}`}${description === '' ? '' : ` (${description.slice(0, 200)})`}.`;
      throw new DriveError(response.status >= 500 ? 'server' : 'auth', said, { status: response.status, reason: code || null });
    }
  }

  #timeout(ms: number): AbortSignal {
    const timeout = AbortSignal.timeout(ms);
    return this.#signal === undefined ? timeout : AbortSignal.any([this.#signal, timeout]);
  }

  /**
   * Uma chamada autenticada. `idempotent`: repete em rede, 5xx, 429 e ritmo (ler, perguntar). Um 401
   * renova o token e tenta mais uma vez (o token pode ter sido revogado e trocado).
   */
  async #call(what: string, url: string, init: RequestInit & { readonly idempotent: boolean; readonly timeoutMs?: number; readonly makeBody?: () => ReadableStream<Uint8Array> }): Promise<Response> {
    let renewed = false;
    const { idempotent: _idempotent, timeoutMs, makeBody, ...request } = init;
    for (let attempt = 1; ; attempt += 1) {
      const token = await this.accessToken();
      let response: Response;
      try {
        // O corpo em fluxo nasce de novo a cada envio (um fluxo só se lê uma vez).
        const body = makeBody === undefined ? {} : { body: makeBody(), duplex: 'half' };
        response = await this.#fetch(url, { ...request, ...body, headers: { ...(request.headers as Record<string, string> | undefined), authorization: `Bearer ${token}` }, signal: this.#timeout(timeoutMs ?? META_TIMEOUT_MS) } as RequestInit);
      } catch (error) {
        if (this.#signal?.aborted === true) throw new DriveError('stopped', 'Stopped.', { cause: error });
        const failure = new DriveError('network', `${what}: could not reach Drive (${messageOf(error)}).`, { cause: error });
        if (!init.idempotent || attempt >= IDEMPOTENT_TRIES) throw failure;
        await sleep(this.#retryDelay(attempt), this.#signal);
        continue;
      }
      if (response.status === 401 && !renewed) {
        renewed = true;
        await response.body?.cancel().catch(() => undefined);
        await this.accessToken(true);
        attempt -= 1;
        continue;
      }
      if (response.ok || response.status === 308) return response;
      const failure = await errorFrom(response, what);
      if (init.idempotent && (failure.kind === 'server' || failure.kind === 'rate') && attempt < IDEMPOTENT_TRIES) {
        await sleep(this.#retryDelay(attempt), this.#signal);
        continue;
      }
      throw failure;
    }
  }

  #url(path: string, query: Record<string, string> = {}): string {
    const url = new URL(path, `${this.#account.apiUrl.replace(/\/+$/u, '')}/`);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    return url.toString();
  }

  // ─────────────────────────────── Ler ───────────────────────────────

  /** O arquivo, ou `null` se ele não existe (ou a conta não o vê). */
  async getFile(id: string): Promise<DriveFile | null> {
    try {
      const response = await this.#call('Reading a Drive file', this.#url(`drive/v3/files/${encodeURIComponent(id)}`, { fields: FILE_FIELDS, supportsAllDrives: 'true' }), { method: 'GET', idempotent: true });
      return asFile(await response.json());
    } catch (error) {
      if (error instanceof DriveError && error.kind === 'notFound') return null;
      throw error;
    }
  }

  /** A busca (`q`), com os mais velhos primeiro: com nomes repetidos, sempre o mesmo vence. */
  async list(q: string): Promise<DriveFile[]> {
    const response = await this.#call(
      'Searching Drive',
      this.#url('drive/v3/files', { q, fields: `files(${FILE_FIELDS})`, orderBy: 'createdTime', pageSize: '20', spaces: 'drive', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' }),
      { method: 'GET', idempotent: true },
    );
    const body = (await response.json()) as { files?: unknown };
    return Array.isArray(body.files) ? body.files.map(asFile) : [];
  }

  // ─────────────────────────────── Escrever ───────────────────────────────

  /** Cria uma pasta. NÃO repete sozinha (repetir poderia criar duas): quem chama procura de novo. */
  async createFolder(name: string, parentId: string): Promise<DriveFile> {
    const response = await this.#call('Creating a Drive folder', this.#url('drive/v3/files', { fields: FILE_FIELDS, supportsAllDrives: 'true' }), {
      method: 'POST',
      idempotent: false,
      headers: { 'content-type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parentId] }),
    });
    return asFile(await response.json());
  }

  /**
   * Abre um upload retomável: de um arquivo NOVO (`{ name, parentId }`) ou de uma revisão nova de um
   * arquivo que já existe (`{ fileId }`, o mesmo id e o mesmo link). Devolve a sessão (o `Location`).
   * Abrir de novo não cria nada (o arquivo só nasce com o último byte): pode repetir.
   */
  async startUpload(target: { readonly name: string; readonly parentId: string } | { readonly fileId: string; readonly name: string }, totalBytes: number): Promise<string> {
    const replace = 'fileId' in target;
    const url = this.#url(replace ? `upload/drive/v3/files/${encodeURIComponent(target.fileId)}` : 'upload/drive/v3/files', { uploadType: 'resumable', fields: FILE_FIELDS, supportsAllDrives: 'true' });
    const metadata = replace ? { name: target.name, mimeType: ZIP_MIME } : { name: target.name, mimeType: ZIP_MIME, parents: [target.parentId] };
    const response = await this.#call(replace ? 'Starting a new revision on Drive' : 'Starting an upload to Drive', url, {
      method: replace ? 'PATCH' : 'POST',
      idempotent: true,
      headers: { 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': ZIP_MIME, 'x-upload-content-length': String(totalBytes) },
      body: JSON.stringify(metadata),
    });
    await response.body?.cancel().catch(() => undefined);
    const location = response.headers.get('location');
    if (location === null || !isAllowedDriveUrl(location)) throw new DriveError('server', 'Drive did not open an upload session.');
    return location;
  }

  /** O fim de um PUT na sessão: 308 (com ou sem `Range`), 200/201 (pronto), ou o erro. */
  async #chunkResult(response: Response, what: string): Promise<ChunkResult> {
    if (response.status === 308) {
      await response.body?.cancel().catch(() => undefined);
      const range = response.headers.get('range');
      const match = range === null ? null : /^bytes=0-(\d+)$/u.exec(range.trim());
      return { kind: 'incomplete', committed: match === null ? 0 : Number(match[1]) + 1 };
    }
    if (response.status === 200 || response.status === 201) return { kind: 'complete', file: asFile(await response.json()) };
    throw await errorFrom(response, what);
  }

  /**
   * Um pedaço: `body` é o zip de `start` a `start + body.length - 1`. Não repete sozinho: depois de
   * uma falha, quem sobe pergunta à sessão até onde chegou (`queryUpload`) e continua de lá.
   */
  async putChunk(session: string, body: Uint8Array, start: number, totalBytes: number): Promise<ChunkResult> {
    const end = start + body.length - 1;
    const response = await this.#call('Uploading to Drive', session, {
      method: 'PUT',
      idempotent: false,
      timeoutMs: CHUNK_TIMEOUT_MS,
      // O tamanho vai no cabeçalho (sem `chunked`), e o corpo em fluxo: com um `Uint8Array` direto, o
      // `fetch` do Node COPIA o pedaço inteiro a cada envio — medido em 13/10/2026, 16 PUTs de 64 MB:
      // pico de 448 MB de ArrayBuffer com a cópia, 130 MB em fluxo.
      headers: { 'content-type': ZIP_MIME, 'content-length': String(body.length), 'content-range': body.length === 0 ? `bytes */${totalBytes}` : `bytes ${start}-${end}/${totalBytes}` },
      makeBody: () =>
        new ReadableStream<Uint8Array>({
          start(controller) {
            if (body.length > 0) controller.enqueue(body);
            controller.close();
          },
        }),
    });
    return this.#chunkResult(response, 'Uploading to Drive');
  }

  /** "Até onde chegou?" (o `Content-Range` com `*` no lugar do intervalo). A sessão vencida (404/410) é `gone`. */
  async queryUpload(session: string, totalBytes: number): Promise<ChunkResult> {
    try {
      const response = await this.#call('Asking Drive where the upload stopped', session, {
        method: 'PUT',
        idempotent: true,
        headers: { 'content-range': `bytes */${totalBytes}` },
        body: new Uint8Array(0),
      });
      return await this.#chunkResult(response, 'Asking Drive where the upload stopped');
    } catch (error) {
      if (error instanceof DriveError && (error.kind === 'notFound' || error.kind === 'gone')) throw new DriveError('gone', 'The Drive upload session expired.', { status: error.status });
      throw error;
    }
  }
}

function messageOf(error: unknown): string {
  if (error instanceof Error) {
    const cause = (error as { cause?: unknown }).cause;
    const detail = cause instanceof Error ? cause.message : '';
    return detail === '' || error.message.includes(detail) ? error.message : `${error.message}: ${detail}`;
  }
  return String(error);
}
