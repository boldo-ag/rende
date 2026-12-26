/**
 * O UPLOAD DA CENA NO NAVEGADOR — arquivo → partes → R2, sem passar pela VPS. Copiado de outro app nosso
 * (`src/lib/client/upload.ts`, 13/10/2026) e adaptado ao envio da cena:
 *
 *   1. `POST /api/uploads`                 → o id (o do job que nasce no fim), as partes e o PUT do thumb
 *   2. `PUT <url do thumb>`                → o preview do `.c4d` (`thumbs/<id>.jpg`), se houver
 *   3. `POST /api/uploads/:id/parts`       → URLs assinadas, 10 por vez
 *   4. `PUT <url assinada>` × N            → partes de 16 MiB, 3 em paralelo
 *   5. `POST /api/uploads/:id/complete`    → o servidor fecha e cria o job (DRAFT, com o probe)
 *
 * QUANDO A REDE CAI: os passos 3 a 5 tentam de novo sozinhos (`withRetry`, regras em
 * `src/lib/uploads/retry.ts`). Sem internet, o upload espera ela voltar sem gastar tentativa, e as
 * partes que já subiram ficam lá. O link de cada parte vence (o bucket responde 403): pede outro. O
 * "complete" pode repetir à vontade — se a resposta do primeiro se perdeu, o servidor responde o
 * mesmo job.
 *
 * O thumb não segura o envio: se ele não subir, a cena sobe igual (e o job fica sem thumb).
 *
 * O `ETag` de cada parte vem do cabeçalho da resposta do PUT. É por isso que o CORS do bucket
 * precisa EXPOR `ETag` (a regra está em `worker/cli/bucket.ts`) — sem isso o navegador esconde o cabeçalho e o fechamento falha.
 */

import { retryable, retryDelayMs, UPLOAD_ATTEMPTS } from '@/lib/uploads/retry';

import { ApiRequestError, postJson } from './api';

export interface UploadProgress {
  readonly loaded: number;
  readonly total: number;
}

interface Started {
  readonly id: string;
  readonly partBytes: number;
  readonly parts: number;
  readonly thumbUrl: string | null;
}

/** O que o servidor devolve no fim: o job que nasceu. */
export interface UploadedScene {
  readonly id: string;
  readonly number: number;
}

/** Durante o upload: trocar o thumb (o artista escolheu outro `.c4d` do zip). */
export interface SceneUploadHandle {
  readonly id: string;
  readonly replaceThumb: (jpeg: Uint8Array) => Promise<void>;
}

const SIGN_BATCH = 10;
const PARALLEL_PARTS = 3;

/** A resposta do bucket, com o status (a do app já vem como `ApiRequestError`). */
class BucketError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'BucketError';
  }
}

/** O status do erro; `null` = nem chegou resposta (a rede caiu no meio). */
function statusOf(error: unknown): number | null {
  if (error instanceof ApiRequestError || error instanceof BucketError) return error.status;
  return null;
}

/** Resolve quando `event` acontecer na janela, ou falha se o upload for cancelado antes. */
function until(event: 'online' | null, ms: number | null, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const finish = (): void => {
      if (timer !== null) clearTimeout(timer);
      if (event !== null) window.removeEventListener(event, finish);
      signal?.removeEventListener('abort', finish);
      if (signal?.aborted === true) reject(signal.reason instanceof Error ? signal.reason : new Error('The upload was cancelled.'));
      else resolve();
    };
    const timer = ms === null ? null : setTimeout(finish, ms);
    if (event !== null) window.addEventListener(event, finish);
    signal?.addEventListener('abort', finish);
    if (signal?.aborted === true) finish();
  });
}

/** Faz `run`, tentando de novo o que falhou pela rede ou pelo servidor; sem internet, espera ela voltar. */
async function withRetry<T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (let attempt = 1; ; ) {
    if (!navigator.onLine) await until('online', null, signal);
    try {
      return await run();
    } catch (error) {
      if (signal?.aborted === true || !retryable(statusOf(error))) throw error;
      // Caiu a internet: espera ela voltar, sem contar a tentativa.
      if (!navigator.onLine) continue;
      if (attempt >= UPLOAD_ATTEMPTS) throw error;
      await until(null, retryDelayMs(attempt), signal);
      attempt += 1;
    }
  }
}

async function putPart(url: string, blob: Blob, resign: () => Promise<string>, signal?: AbortSignal): Promise<string> {
  let current = url;
  return withRetry(async () => {
    const response = await fetch(current, { method: 'PUT', body: blob, ...(signal === undefined ? {} : { signal }) });
    // Lê a resposta até o fim, mesmo vazia: largada pela metade, o Chrome a marca como abortada no
    // DevTools e a conexão pode ficar presa (são só 6 por servidor).
    await response.arrayBuffer().catch(() => undefined);
    // O link venceu (depois de muito tempo sem internet): outro, e tenta de novo.
    if (response.status === 403) {
      current = await resign();
      throw new BucketError('The upload link expired.', 503);
    }
    if (!response.ok) throw new BucketError(`The bucket refused a part (${response.status}).`, response.status);
    const etag = response.headers.get('etag');
    // Configuração do bucket, não a rede: tentar de novo não adianta.
    if (etag === null) throw new BucketError('The bucket did not expose the ETag header. Check its CORS settings.', 400);
    return etag;
  }, signal);
}

/** O PUT do thumb (`image/jpeg`, o tamanho exato que o servidor assinou). */
async function putThumb(url: string, jpeg: Uint8Array, signal?: AbortSignal): Promise<void> {
  await withRetry(async () => {
    const response = await fetch(url, { method: 'PUT', body: new Blob([jpeg as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }), headers: { 'content-type': 'image/jpeg' }, ...(signal === undefined ? {} : { signal }) });
    await response.arrayBuffer().catch(() => undefined);
    if (!response.ok) throw new BucketError(`The bucket refused the preview (${response.status}).`, response.status);
  }, signal);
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

export interface UploadSceneOptions {
  /** O preview do `.c4d` escolhido, já tirado do arquivo (`scene-file.ts`), ou `null`. */
  readonly thumb: Uint8Array | null;
  readonly onProgress: (progress: UploadProgress) => void;
  /** Assim que o envio existe (antes dos bytes): a tela já pode trocar o thumb. */
  readonly onStarted?: (handle: SceneUploadHandle) => void;
  /**
   * Lido no FIM: o `.c4d` escolhido (o artista pode trocar enquanto sobe) e o nome que ele já deu. No
   * job avulso de upscale (marco 10), as imagens, a escala, a prioridade e o "para quem".
   */
  readonly finish: () => {
    readonly sceneFile: string;
    readonly name: string | null;
    readonly upscale?: { readonly scale: 2 | 4; readonly images: readonly string[]; readonly priority: number; readonly billing: 'COMPANY' | 'PERSONAL' | null };
  };
  readonly signal?: AbortSignal;
}

export async function uploadScene(file: File, options: UploadSceneOptions): Promise<UploadedScene> {
  const { signal } = options;
  const started = await postJson<Started>('/api/uploads', { fileName: file.name, sizeBytes: file.size, thumbBytes: options.thumb?.length ?? null });

  // O thumb sobe numa fila própria: o de agora e, se o artista trocar o `.c4d`, o seguinte.
  let thumbs: Promise<void> = started.thumbUrl === null || options.thumb === null ? Promise.resolve() : putThumb(started.thumbUrl, options.thumb, signal).catch(() => undefined);
  const replaceThumb = async (jpeg: Uint8Array): Promise<void> => {
    thumbs = thumbs.then(async () => {
      const { url } = await postJson<{ url: string }>(`/api/uploads/${started.id}/thumb`, { bytes: jpeg.length });
      await putThumb(url, jpeg, signal);
    }).catch(() => undefined);
    await thumbs;
  };
  options.onStarted?.({ id: started.id, replaceThumb });

  const done: { partNumber: number; etag: string }[] = [];
  let loaded = 0;
  options.onProgress({ loaded, total: file.size });
  const sign = (partNumbers: readonly number[]) =>
    withRetry(() => postJson<{ urls: { partNumber: number; url: string }[] }>(`/api/uploads/${started.id}/parts`, { partNumbers }), signal);

  try {
    const numbers = Array.from({ length: started.parts }, (_, index) => index + 1);
    for (let from = 0; from < numbers.length; from += SIGN_BATCH) {
      const { urls } = await sign(numbers.slice(from, from + SIGN_BATCH));
      await pool(urls, PARALLEL_PARTS, async ({ partNumber, url }) => {
        const start = (partNumber - 1) * started.partBytes;
        const blob = file.slice(start, start + started.partBytes);
        const resign = async (): Promise<string> => (await sign([partNumber])).urls[0]?.url ?? url;
        const etag = await putPart(url, blob, resign, signal);
        done.push({ partNumber, etag });
        loaded += blob.size;
        options.onProgress({ loaded, total: file.size });
      });
    }
    await thumbs;
    const { sceneFile, name, upscale } = options.finish();
    const job = await withRetry(() => postJson<UploadedScene>(`/api/uploads/${started.id}/complete`, { parts: done, sceneFile, name, ...(upscale === undefined ? {} : { upscale }) }), signal);
    return { id: job.id, number: job.number };
  } catch (error) {
    // Desistir limpa o multipart no bucket; se até isso falhar, a regra do bucket aborta o multipart
    // esquecido (`npm run dev:bucket`; no R2, ele mesmo aborta depois de 7 dias).
    await fetch(`/api/uploads/${started.id}`, { method: 'DELETE' }).catch(() => undefined);
    throw error instanceof Error ? error : new Error('The upload failed.');
  }
}
