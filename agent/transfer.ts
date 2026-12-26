/**
 * O AGENTE E O R2 (marco 4) — baixar a cena e subir as saídas, sempre por LINKS ASSINADOS que o
 * servidor dá: o agente não tem chave do bucket nenhuma.
 *
 *   - A CENA: o `claim` traz um GET assinado (1 h). O download vai para um arquivo, em pedaços (a
 *     cena pode ter GBs), e retoma de onde parou (`Range`) quando a rede cai; o tamanho final tem
 *     que ser o do job. Link vencido (403) não melhora tentando de novo: a tarefa falha com a frase,
 *     e a próxima tentativa vem com um link novo.
 *   - AS SAÍDAS: antes do `complete`, o agente pede os links (`upload-urls`, até 50 por pedido, só da
 *     tarefa que ele segura) e sobe cada arquivo num PUT, 3 por vez, com o tipo e o tamanho exatos
 *     que o servidor assinou. Falhou: tenta de novo (o link vencido é pedido de novo); esgotou: a
 *     tarefa falha com o erro. Nenhuma URL vai para o log inteira (a assinatura é um segredo de
 *     15 min): só o caminho, sem a consulta.
 *
 * Node puro (o Bun tem tudo isto): os testes do Vitest importam direto.
 */

import { openAsBlob } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { UPLOAD_URLS_BATCH, type OutputFileReport } from '../src/lib/agent/protocol';

import { AgentHttpError, isRetryable, type AgentApi } from './api';
import { backoffDelay, retry, sleep } from './backoff';
import { isNoSpace } from './disk';

/** Uma transferência com o R2 que não deu certo. `status`: a resposta do bucket (`null`: a rede). */
export class TransferError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
  ) {
    super(message);
    this.name = 'TransferError';
  }
}

/** O link sem a assinatura: é o que pode aparecer num log ou numa frase de erro. */
export function redactUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return '(link)';
  }
}

/** A rede, o 5xx, o 429 e o 408 merecem outra tentativa; o 4xx do bucket, não. */
function retryableStatus(status: number | null): boolean {
  return status === null || status >= 500 || status === 429 || status === 408;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ─────────────────────────────── Baixar a cena ───────────────────────────────

export interface DownloadOptions {
  /** O tamanho que o arquivo tem que ter no fim (o do job). `null`: não confere. */
  readonly expectedBytes: number | null;
  readonly signal?: AbortSignal;
  /** Quantas vezes tentar (retomando de onde parou). Padrão: 5. */
  readonly attempts?: number;
  readonly fetch?: typeof fetch;
  /** De tempos em tempos: os bytes que já chegaram. */
  readonly onProgress?: (bytes: number) => void;
}

async function sizeOf(path: string): Promise<number> {
  try {
    return (await stat(path)).size;
  } catch {
    return 0;
  }
}

/** Baixa `url` em `target`, retomando de onde parou. Devolve o tamanho final. */
export async function downloadToFile(url: string, target: string, options: DownloadOptions): Promise<number> {
  const fetchImpl = options.fetch ?? fetch;
  const attempts = options.attempts ?? 5;
  // Uma função, e não o campo direto: o TypeScript não sabe que o sinal muda durante o `await`.
  const stopped = (): boolean => options.signal?.aborted === true;
  let lastError: TransferError | null = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (stopped()) throw new TransferError('The download was stopped.', null);
    const have = await sizeOf(target);
    if (options.expectedBytes !== null && have === options.expectedBytes) return have;
    try {
      const response = await fetchImpl(url, { headers: have > 0 ? { range: `bytes=${have}-` } : {}, ...(options.signal === undefined ? {} : { signal: options.signal }) });
      if (response.status === 403) throw new TransferError('The scene link expired or was refused (403). The next attempt gets a new one.', 403);
      if (response.status === 416 && have > 0) {
        // O que já baixou é o arquivo inteiro (ou mais): o tamanho decide abaixo.
        await response.body?.cancel();
        break;
      }
      if (!response.ok || response.body === null) throw new TransferError(`The bucket answered ${response.status} for ${redactUrl(url)}.`, response.status);
      // 206: continua de onde parou. 200: o bucket mandou o arquivo inteiro de novo — recomeça.
      const append = response.status === 206 && have > 0;
      let received = append ? have : 0;
      let lastReport = Date.now();
      // Cada pedaço vai para o disco antes do próximo: se a rede cair, o que chegou fica, e a próxima
      // tentativa pede só o resto.
      const handle = await open(target, append ? 'a' : 'w');
      try {
        for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
          await handle.write(chunk);
          received += chunk.length;
          if (Date.now() - lastReport > 5000) {
            lastReport = Date.now();
            options.onProgress?.(received);
          }
        }
      } finally {
        await handle.close();
      }
      options.onProgress?.(received);
      if (options.expectedBytes === null || received === options.expectedBytes) return received;
      lastError = new TransferError(`The scene download stopped at ${received} of ${options.expectedBytes} bytes.`, null);
    } catch (error) {
      // Disco cheio não melhora tentando de novo: a cena vai para outra máquina (`disk.ts`).
      if (isNoSpace(error)) throw error;
      const failure = error instanceof TransferError ? error : new TransferError(`Could not download the scene (${messageOf(error)}).`, null);
      if (!retryableStatus(failure.status) || stopped()) throw failure;
      lastError = failure;
    }
    if (attempt < attempts) await sleep(backoffDelay(attempt, { baseMs: 2000, maxMs: 30_000 }), options.signal);
  }
  const size = await sizeOf(target);
  if (options.expectedBytes !== null && size !== options.expectedBytes) {
    throw lastError ?? new TransferError(`The scene has ${size} bytes, and the job says ${options.expectedBytes}.`, null);
  }
  return size;
}

// ─────────────────────────────── Subir as saídas ───────────────────────────────

/** Um PUT assinado: o arquivo do disco, com o tipo que o servidor assinou (o tamanho vai sozinho). */
export async function putFile(url: string, path: string, contentType: string, options: { readonly signal?: AbortSignal; readonly fetch?: typeof fetch } = {}): Promise<void> {
  const fetchImpl = options.fetch ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(url, { method: 'PUT', body: await openAsBlob(path), headers: { 'content-type': contentType }, ...(options.signal === undefined ? {} : { signal: options.signal }) });
  } catch (error) {
    throw new TransferError(`Could not reach the bucket (${messageOf(error)}).`, null);
  }
  await response.arrayBuffer().catch(() => undefined);
  if (!response.ok) throw new TransferError(`The bucket refused ${redactUrl(url)} (${response.status}).`, response.status);
}

/**
 * Uma saída a subir: o relatório do protocolo e, quando o arquivo ainda não está no lugar do nome (o
 * AOV com arquivo próprio subindo ao vivo, antes de ir para `AOV/` — 0.7.0), o caminho de onde lê-lo.
 */
export type UploadFile = OutputFileReport & { readonly source?: string };

export interface UploadOutputsInput {
  readonly api: AgentApi;
  readonly taskId: string;
  /** A pasta do job, de onde os nomes são relativos. */
  readonly jobDir: string;
  readonly files: readonly UploadFile[];
  readonly signal?: AbortSignal;
  /** Quantas vezes tentar cada arquivo. Padrão: 5. */
  readonly attempts?: number;
  readonly fetch?: typeof fetch;
  readonly onRetry?: (name: string, error: unknown) => void;
}

/** Roda `work` sobre os itens, `limit` de cada vez. */
async function pool<T>(items: readonly T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next] as T;
      next += 1;
      await work(item);
    }
  });
  await Promise.all(lanes);
}

/** Os links de um lote, tentando de novo enquanto o servidor não responde. O 409 (não é mais nossa) sobe. */
async function linksFor(input: UploadOutputsInput, files: readonly UploadFile[]) {
  const reply = await retry(() => input.api.uploadUrls(input.taskId, files.map((file) => ({ name: file.name, bytes: file.bytes }))), {
    isRetryable,
    maxAttempts: 6,
    backoff: { baseMs: 2000, maxMs: 30_000 },
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  });
  return new Map(reply.files.map((file) => [file.name, file]));
}

/**
 * Sobe as saídas da tarefa para o R2 e devolve a lista com a chave de cada uma. Um arquivo que não
 * sobe depois das tentativas derruba tudo (`TransferError`): a tarefa falha com a frase. O
 * `AgentHttpError` do servidor (409: a tarefa não é mais desta máquina; 401) sobe como veio.
 */
export async function uploadOutputs(input: UploadOutputsInput): Promise<OutputFileReport[]> {
  const attempts = input.attempts ?? 5;
  const out: OutputFileReport[] = [];
  for (let from = 0; from < input.files.length; from += UPLOAD_URLS_BATCH) {
    const batch = input.files.slice(from, from + UPLOAD_URLS_BATCH);
    const links = await linksFor(input, batch);
    await pool(batch, 3, async (file) => {
      let link = links.get(file.name);
      if (link === undefined) throw new TransferError(`The server gave no upload link for ${file.name}.`, null);
      for (let attempt = 1; ; attempt += 1) {
        try {
          await putFile(link.url, file.source ?? join(input.jobDir, ...file.name.split('/')), link.contentType, { ...(input.signal === undefined ? {} : { signal: input.signal }), ...(input.fetch === undefined ? {} : { fetch: input.fetch }) });
          out.push({ name: file.name, bytes: file.bytes, frame: file.frame, key: link.key });
          return;
        } catch (error) {
          const failure = error instanceof TransferError ? error : new TransferError(messageOf(error), null);
          // O link venceu (403): outro, e a tentativa conta. Outro 4xx do bucket não melhora.
          const expired = failure.status === 403;
          if ((!expired && !retryableStatus(failure.status)) || attempt >= attempts || input.signal?.aborted === true) {
            throw new TransferError(`Could not upload ${file.name} to the farm storage after ${attempt} ${attempt === 1 ? 'try' : 'tries'}: ${failure.message}`, failure.status);
          }
          input.onRetry?.(file.name, failure);
          await sleep(backoffDelay(attempt, { baseMs: 1000, maxMs: 20_000 }), input.signal);
          if (expired) link = (await linksFor(input, [file])).get(file.name) ?? link;
        }
      }
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** O erro do servidor que tira a tarefa da máquina (409) ou o token (401): não é falha do upload. */
export function isServerVerdict(error: unknown): error is AgentHttpError {
  return error instanceof AgentHttpError && (error.status === 409 || error.status === 401);
}
