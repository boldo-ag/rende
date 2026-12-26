/**
 * O UPLOAD RETOMÁVEL — o zip vai para a sessão do Drive em pedaços (64 MB por padrão), cada um
 * conferido pelo 308 + `Range` antes do próximo.
 *
 * A MEMÓRIA: um `Uint8Array` do tamanho do pedaço, reusado do começo ao fim. O `ZipReader` o enche a
 * partir do R2 (em fluxo, com o `Range` do arquivo da vez) e só então ele sobe. O pedaço que falha
 * sobe de novo DA MEMÓRIA, a partir do byte que o Drive diz ter guardado — o R2 não é lido duas vezes.
 *
 * DEPOIS DE UMA FALHA (rede, 5xx, 429, o Drive recusando por ritmo): espera (2 s, 4 s… até 60 s),
 * pergunta à sessão até onde chegou (`bytes *` + o total) e continua de lá; o Drive pode ter guardado
 * só parte do pedaço. Seis falhas seguidas sem nenhum byte novo: a tentativa da entrega desiste, com
 * o ponto de retomada salvo — a próxima continua do último pedaço confirmado.
 *
 * A CADA PEDAÇO CONFIRMADO, `onCommit` grava no banco o byte e o ponto de retomada do zip
 * (`ZipCheckpoint`): o worker que reinicia no meio de 100 GB continua dali, e não do zero.
 *
 * O MD5: o Drive devolve o `md5Checksum` do arquivo; com o zip inteiro passando por aqui (nenhuma
 * retomada de outro processo), o MD5 do que subiu é comparado com o dele na conferência.
 */

import { createHash } from 'node:crypto';

import { DriveError, type ChunkResult, type DriveClient, type DriveFile } from './drive';
import type { ZipCheckpoint, ZipReader } from './zip';

export interface UploadProgress {
  /** Até onde o Drive guardou. */
  readonly committed: number;
  /** De onde o zip continua (o mesmo byte). */
  readonly checkpoint: ZipCheckpoint;
  /** Os bytes que este pedaço acrescentou (para o total do dia). */
  readonly newBytes: number;
}

export interface UploadInput {
  readonly drive: Pick<DriveClient, 'putChunk' | 'queryUpload'>;
  readonly session: string;
  readonly reader: ZipReader;
  readonly totalBytes: number;
  /** Até onde o Drive já tem (o leitor pode estar antes: os bytes entre os dois são pulados). */
  readonly committed: number;
  readonly chunkBytes: number;
  readonly onCommit: (progress: UploadProgress) => Promise<void>;
  readonly signal?: AbortSignal;
  readonly log?: (msg: string, extra: Record<string, unknown>) => void;
  /** A espera depois da n-ésima falha seguida (o teste a encurta). */
  readonly retryDelayMs?: (failures: number) => number;
  readonly maxFailures?: number;
}

export interface UploadResult {
  readonly file: DriveFile;
  /** O MD5 (hex) de todo o zip, quando ele passou inteiro por este upload; `null` numa retomada. */
  readonly md5: string | null;
  /** O byte de onde este upload começou (0, ou a retomada). */
  readonly resumedFrom: number;
  /** Quantas vezes o upload parou e continuou. */
  readonly interruptions: number;
}

const MAX_FAILURES = 6;

function defaultDelay(failures: number): number {
  return Math.min(60_000, 2_000 * 2 ** (failures - 1));
}

/** Falha de rede, do servidor ou de ritmo: perguntar e continuar. O resto sobe para quem chamou. */
function retryable(error: unknown): boolean {
  return error instanceof DriveError && (error.kind === 'network' || error.kind === 'server' || error.kind === 'rate');
}

function stopped(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw new DriveError('stopped', 'Stopped.');
}

function wait(ms: number, signal: AbortSignal | undefined): Promise<void> {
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

/** A sessão que não existe mais (404/410 num pedaço): a entrega abre outra e começa do zero. */
function sessionGone(error: unknown): DriveError | null {
  if (error instanceof DriveError && (error.kind === 'gone' || error.kind === 'notFound')) return new DriveError('gone', 'The Drive upload session expired.', { status: error.status });
  return null;
}

export async function uploadZip(input: UploadInput): Promise<UploadResult> {
  const { drive, session, reader, totalBytes: total, signal } = input;
  const delay = input.retryDelayMs ?? defaultDelay;
  const maxFailures = input.maxFailures ?? MAX_FAILURES;
  const md5 = reader.offset === 0 ? createHash('md5') : null;
  const resumedFrom = input.committed;
  const buffer = new Uint8Array(Math.max(1, Math.min(input.chunkBytes, total)));
  let committed = input.committed;
  let interruptions = 0;

  if (committed < reader.offset || committed > total) throw new DriveError('gone', `Drive has ${committed} bytes, but the zip resumes at byte ${reader.offset}.`);
  // O Drive guardou mais que o ponto de retomada (o worker morreu no meio de um pedaço): os bytes
  // entre os dois são lidos (o CRC e o MD5 precisam deles) e não sobem de novo.
  while (reader.offset < committed) {
    stopped(signal);
    const n = await reader.fill(buffer.subarray(0, Math.min(buffer.length, committed - reader.offset)));
    if (n === 0) throw new Error(`zip: ended at byte ${reader.offset}, before ${committed}`);
    md5?.update(buffer.subarray(0, n));
  }

  const finish = (file: DriveFile): UploadResult => ({ file, md5: md5 === null ? null : md5.digest('hex'), resumedFrom, interruptions });

  for (;;) {
    stopped(signal);
    const chunkStart = committed;
    const n = await reader.fill(buffer.subarray(0, Math.min(buffer.length, total - chunkStart)));
    if (n !== Math.min(buffer.length, total - chunkStart)) throw new Error(`zip: ${n} bytes at ${chunkStart}, expected ${Math.min(buffer.length, total - chunkStart)}`);
    md5?.update(buffer.subarray(0, n));
    const chunkEnd = chunkStart + n;
    const checkpoint = reader.checkpoint();
    let known = chunkStart;
    let failures = 0;
    let ask = n === 0;
    let done: DriveFile | null = null;

    // Este pedaço, até o Drive confirmar o último byte dele (ou o arquivo inteiro).
    for (;;) {
      let result: ChunkResult;
      try {
        result = ask ? await drive.queryUpload(session, total) : await drive.putChunk(session, buffer.subarray(known - chunkStart, n), known, total);
        ask = false;
      } catch (error) {
        const gone = sessionGone(error);
        if (gone !== null) throw gone;
        if (!retryable(error)) throw error;
        failures += 1;
        interruptions += 1;
        if (failures > maxFailures) throw error;
        input.log?.('Drive upload interrupted; asking where it stopped', { at: known, of: total, failures, error: error instanceof Error ? error.message : String(error) });
        await wait(delay(failures), signal);
        ask = true;
        continue;
      }
      if (result.kind === 'complete') {
        if (chunkEnd !== total) throw new DriveError('server', `Drive finished the upload at byte ${chunkEnd} of ${total}.`);
        done = result.file;
        break;
      }
      if (result.committed < chunkStart || result.committed > chunkEnd) {
        throw new DriveError('gone', `Drive says it has ${result.committed} bytes; this piece was ${chunkStart}-${chunkEnd}.`);
      }
      if (result.committed > known) failures = 0;
      known = result.committed;
      if (known === chunkEnd) {
        // O último byte confirmado sem o 200: só a pergunta diz se o arquivo nasceu.
        if (chunkEnd === total) {
          failures += 1;
          if (failures > maxFailures) throw new DriveError('server', 'Drive has every byte of the zip but did not finish the file.');
          if (failures > 1) await wait(delay(failures - 1), signal);
          ask = true;
          continue;
        }
        break;
      }
    }

    const newBytes = chunkEnd - committed;
    committed = chunkEnd;
    await input.onCommit({ committed, checkpoint, newBytes });
    if (done !== null) return finish(done);
  }
}
