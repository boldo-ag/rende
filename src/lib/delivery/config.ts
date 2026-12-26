/**
 * A CONFIGURAÇÃO DA ENTREGA — o ambiente e os dois arquivos da conta do Drive, lidos pelo worker.
 *
 *   DRIVE_CREDENTIALS_FILE   o `credentials.json` do app OAuth "installed" (o mesmo da farm antiga)
 *   DRIVE_TOKEN_FILE         o `token.json` da `farm@example.com` (escopo `drive`), com o `refresh_token`
 *   DRIVE_ROOT_FOLDER_ID     a pasta "Renders" (o id, do fim do endereço dela no Drive)
 *   DRIVE_CHUNK_MB           o pedaço do upload (padrão 64; múltiplo de 0,25 — a regra do Drive)
 *   DRIVE_PARALLEL           quantas entregas sobem ao mesmo tempo (padrão 3, de 1 a 8; 20/11/2026)
 *   DRIVE_API_URL            só para teste: o Drive de mentira (`http://` só em localhost)
 *
 * Na VPS os dois arquivos moram em `/root/repos/rende/secrets/drive/` (fora do git e da imagem) e
 * entram no worker só para leitura (`docker/compose.yml`). Sem qualquer um dos três primeiros, a
 * entrega fica DESLIGADA e o Rende sobe igual: o worker diz no log o que falta (uma vez), e os pedidos
 * de entrega esperam na fila (`PENDING`) até a conta chegar.
 *
 * Arquivo que qualquer usuário da máquina lê é recusado (o mesmo cuidado do `tokenFile` do agente):
 * o `token.json` é a conta do Drive inteira.
 *
 * Os dois formatos de `token.json` valem: o do Python (`google-auth`: `refresh_token`, `client_id`, `client_secret`) e o do Node (`refresh_token`, `access_token`).
 * Só o `refresh_token` importa: o token de acesso é pedido de novo quando o worker sobe.
 */

import { readFileSync, statSync } from 'node:fs';

import { isAllowedDriveUrl, GOOGLE_API_URL, GOOGLE_TOKEN_URL, type DriveAccount } from './drive';
import { isDriveId } from './naming';

/** O pedaço padrão do upload: 64 MB (o que fica na memória do worker durante a entrega). */
export const DEFAULT_CHUNK_BYTES = 64 * 1024 * 1024;
/** O Drive quer pedaços múltiplos de 256 KB (menos o último). */
export const CHUNK_UNIT = 256 * 1024;

export interface DriveSettings {
  readonly account: DriveAccount;
  readonly rootFolderId: string;
  readonly chunkBytes: number;
}

export type DriveConfig = { readonly on: true; readonly settings: DriveSettings } | { readonly on: false; readonly reason: string };

/** O que a leitura de arquivo precisa (o teste passa arquivos de mentira). */
export interface ConfigFiles {
  readText(path: string): string;
  /** O modo do arquivo (`stat.mode`), ou `null` onde não se aplica (Windows). */
  mode(path: string): number | null;
}

const NODE_FILES: ConfigFiles = {
  readText: (path) => readFileSync(path, 'utf8'),
  mode: (path) => (process.platform === 'win32' ? null : statSync(path).mode),
};

function errorCode(error: unknown): string {
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : error instanceof Error ? error.message : String(error);
}

function readJson(files: ConfigFiles, variable: string, path: string): Record<string, unknown> | string {
  let text: string;
  try {
    const mode = files.mode(path);
    if (mode !== null && (mode & 0o004) !== 0) return `${variable} (${path}) can be read by anyone on the machine. Make it readable only by its owner and group (chmod 640).`;
    text = files.readText(path);
  } catch (error) {
    return `cannot read ${variable} (${path}): ${errorCode(error)}`;
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return `${variable} (${path}) is not a JSON object.`;
    return parsed as Record<string, unknown>;
  } catch {
    return `${variable} (${path}) is not valid JSON.`;
  }
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/**
 * Quantas entregas sobem ao mesmo tempo (20/11/2026). Cada upload para o Drive fica em ~7 MB/s, e a VPS
 * sobe ~35 MB/s: uma de cada vez, um zip de 7 GB segurava a fila por 18 min. Três juntas sobem ~3× mais,
 * e a memória é um pedaço (64 MB) por entrega. Valor errado: o padrão, com o aviso no log.
 */
export const DEFAULT_DELIVERY_LANES = 3;
export const MAX_DELIVERY_LANES = 8;

export function deliveryLanesFrom(raw: string | undefined): { readonly lanes: number; readonly warning: string | null } {
  if (raw === undefined || raw.trim() === '') return { lanes: DEFAULT_DELIVERY_LANES, warning: null };
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > MAX_DELIVERY_LANES) {
    return { lanes: DEFAULT_DELIVERY_LANES, warning: `DRIVE_PARALLEL has to be a whole number from 1 to ${MAX_DELIVERY_LANES} (got "${raw}"); using ${DEFAULT_DELIVERY_LANES}.` };
  }
  return { lanes: value, warning: null };
}

/** O pedaço do upload em bytes (`DRIVE_CHUNK_MB`), ou a frase do erro. */
export function chunkBytesFrom(raw: string | undefined): number | string {
  if (raw === undefined || raw.trim() === '') return DEFAULT_CHUNK_BYTES;
  const mb = Number(raw);
  const bytes = Math.round(mb * 1024 * 1024);
  if (!Number.isFinite(mb) || bytes < CHUNK_UNIT || bytes > 1024 * 1024 * 1024 || bytes % CHUNK_UNIT !== 0) return `DRIVE_CHUNK_MB has to be a multiple of 0.25 between 0.25 and 1024 (got "${raw}").`;
  return bytes;
}

/** Lê o ambiente e os arquivos. Nunca lança: o que falta vira `{ on: false, reason }`. */
export function loadDriveConfig(env: Readonly<Record<string, string | undefined>> = process.env, files: ConfigFiles = NODE_FILES): DriveConfig {
  const credentialsFile = text(env['DRIVE_CREDENTIALS_FILE']);
  const tokenFile = text(env['DRIVE_TOKEN_FILE']);
  const rootFolderId = text(env['DRIVE_ROOT_FOLDER_ID']);
  const missing = [credentialsFile === null ? 'DRIVE_CREDENTIALS_FILE' : null, tokenFile === null ? 'DRIVE_TOKEN_FILE' : null, rootFolderId === null ? 'DRIVE_ROOT_FOLDER_ID' : null].filter((name): name is string => name !== null);
  if (missing.length > 0 || credentialsFile === null || tokenFile === null || rootFolderId === null) return { on: false, reason: `${missing.join(', ')} not set` };
  if (!isDriveId(rootFolderId)) return { on: false, reason: 'DRIVE_ROOT_FOLDER_ID is not a Drive folder id.' };

  const chunk = chunkBytesFrom(env['DRIVE_CHUNK_MB']);
  if (typeof chunk === 'string') return { on: false, reason: chunk };

  const apiOverride = text(env['DRIVE_API_URL']);
  if (apiOverride !== null && !isAllowedDriveUrl(apiOverride)) return { on: false, reason: 'DRIVE_API_URL has to be https:// (http:// only for this machine).' };

  const credentials = readJson(files, 'DRIVE_CREDENTIALS_FILE', credentialsFile);
  if (typeof credentials === 'string') return { on: false, reason: credentials };
  const token = readJson(files, 'DRIVE_TOKEN_FILE', tokenFile);
  if (typeof token === 'string') return { on: false, reason: token };

  // O `credentials.json` do Google Cloud: o app "installed" (o da farm) ou "web".
  const app = (credentials['installed'] ?? credentials['web'] ?? credentials) as Record<string, unknown>;
  const clientId = text(app['client_id']) ?? text(token['client_id']);
  const clientSecret = text(app['client_secret']) ?? text(token['client_secret']);
  const refreshToken = text(token['refresh_token']);
  if (clientId === null || clientSecret === null) return { on: false, reason: 'DRIVE_CREDENTIALS_FILE has no client_id and client_secret.' };
  if (refreshToken === null) return { on: false, reason: 'DRIVE_TOKEN_FILE has no refresh_token. Make a new token.json (the farm account, drive scope).' };

  const apiUrl = (apiOverride ?? GOOGLE_API_URL).replace(/\/+$/u, '');
  const tokenUrl = apiOverride === null ? GOOGLE_TOKEN_URL : `${apiUrl}/token`;
  return { on: true, settings: { account: { clientId, clientSecret, refreshToken, apiUrl, tokenUrl }, rootFolderId, chunkBytes: chunk } };
}
