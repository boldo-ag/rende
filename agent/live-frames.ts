/**
 * OS FRAMES AO VIVO (0.7.0) — cada frame sobe para o R2 e entra no painel assim que TERMINA, em vez de
 * esperar o bloco inteiro (~13 min num bloco de 10 frames da CENA04). Assim o erro aparece
 * cedo, e não só no fim.
 *
 * QUANDO UM FRAME TERMINOU — a régua do ceder (marco 5): ele tem a imagem principal E
 *   - o C4D começou um frame depois dele (a linha "Rendering frame N" do log: o C4D grava o frame
 *     antes de começar o seguinte); ou
 *   - a imagem principal de um frame depois dele já apareceu; ou
 *   - os arquivos dele (a imagem principal, os AOVs do multipass e o AOV com arquivo próprio) estão
 *     parados há `settleMs` (5 s) — o stdout em blocos da torre atrasa a linha do log.
 * O processo que saiu não decide nada aqui: no fim da tarefa, o `complete` (ou o `yield`) leva o que
 * faltou; e numa falha o último frame, que pode estar pela metade, não sobe.
 *
 * A FILA, em ordem, um frame de cada vez: o frame que terminou entra no fim; o da vez pede os links
 * (`upload-urls`), sobe os arquivos (3 PUTs por vez, com as tentativas de `transfer.ts`) e chama
 * `tasks/:id/frames`, que registra os arquivos e conta o frame. Atrasou (rede lenta)? A fila cresce e
 * alcança depois. O render não espera nada: o C4D é outro processo, e aqui só se lê o disco.
 *
 * NUNCA UM ARQUIVO PELA METADE: só sobe o frame que terminou pela régua acima; o PUT leva o tamanho
 * assinado (o bucket recusa outro); e, depois de subir, o tamanho e a hora são conferidos de novo —
 * mudou no meio, o arquivo fica marcado e sobe outra vez no fim da tarefa. O frame que terminou pelos
 * 5 s parados é olhado de novo quando o C4D passa para o seguinte: um AOV que chegou atrasado sobe e
 * é registrado na hora.
 *
 * DEU ERRADO (um frame que não sobe para o R2 depois das tentativas, o 409 de quem não segura mais a
 * tarefa, um 401): a fila desta tarefa para. Nada se perde: o fim da tarefa sobe tudo o que não subiu,
 * como antes da 0.7.0, e, se nem assim, a tarefa falha com a frase.
 *
 * O SERVIDOR NÃO RESPONDE (0.8.1, a queda de 13/10/2026: a rede, um 5xx, o tempo esgotado): a fila NÃO
 * para. O frame da vez e os seguintes esperam, em ordem, e vão assim que o servidor voltar — tentando
 * de novo com espera crescente (5 s a 30 s). Antes, a fila parava na primeira queda, e os frames feitos
 * durante ela só iam no fim da tarefa; se o servidor devolvesse a tarefa no meio, eles eram
 * renderizados de novo. Se, na volta, o servidor disser que a tarefa não é mais desta máquina (409),
 * aí sim a fila para e eles ficam de fora, como sempre. No fim do render, a fila tenta uma última vez
 * e, sem resposta, entrega o resto ao `complete` (que tenta até o servidor voltar).
 *
 * O AOV COM ARQUIVO PRÓPRIO (Cryptomatte) cai na raiz do job (neste Mac) ou na pasta da cena, e só no
 * fim da tarefa vai para `AOV/` (`collectAovs`). Aqui ele sobe com o nome FINAL (`AOV/<nome>`), lido
 * de onde está agora (`frameFiles`); no fim, `split` reconhece que ele já subiu e não sobe de novo.
 */

import { stat } from 'node:fs/promises';
import { join } from 'node:path';

import type { OutputFileReport } from '../src/lib/agent/protocol';

import { isRetryable, type AgentApi } from './api';
import { backoffDelay, retry, sleep, type BackoffOptions } from './backoff';
import { describe, type Logger } from './logger';
import { frameFiles, type FrameFileEntry, type FrameFilesInput } from './outputs';
import { isServerVerdict, uploadOutputs } from './transfer';

export interface LiveFramesOptions {
  readonly api: AgentApi;
  readonly taskId: string;
  /** `job #12 frames 1-10`, para o log. */
  readonly label: string;
  readonly logger: Logger;
  /** A pasta do job, a base dos nomes e a pasta da cena (com a foto de antes do render). */
  readonly files: FrameFilesInput;
  /** Os frames da tarefa, na ordem do render. */
  readonly frames: readonly number[];
  /** Dispara quando a tarefa para (o servidor mandou parar, o agente vai sair): o upload da vez para junto. */
  readonly signal: AbortSignal;
  /** Quanto tempo os arquivos de um frame têm que ficar parados, sem a linha do frame seguinte. */
  readonly settleMs: number;
  /** Quantas vezes tentar cada arquivo. Padrão: 5 (`transfer.ts`). */
  readonly attempts?: number;
  /**
   * As esperas pelo servidor que não responde: entre as tentativas do registro do frame (padrão 1 s a
   * 30 s) e entre as voltas da fila parada esperando por ele (padrão 5 s a 30 s). O teste encurta.
   */
  readonly serverBackoff?: BackoffOptions;
  readonly fetch?: typeof fetch;
  /** O tempo do frame que terminou, lido do log (marco 8, `FrameTimer.frameTiming`); `null`: ainda não se sabe. */
  readonly timing?: (frame: number) => { readonly seconds: number | null; readonly redshiftSeconds: number | null } | null;
}

/** Um arquivo como estava no disco: o tamanho e a hora. */
function fileSignature(file: { readonly bytes: number; readonly mtimeMs: number }): string {
  return `${file.bytes}:${file.mtimeMs}`;
}

function filesSignature(files: readonly FrameFileEntry[]): string {
  return files.map((file) => `${file.name}:${fileSignature(file)}`).join('|');
}

export class LiveFrames {
  /** Quantos frames do começo da tarefa já estão registrados no servidor. */
  saved = 0;
  /** Quantos frames do começo já terminaram (na fila, subindo, ou registrados). */
  decided = 0;
  /** Por que a fila parou; `null`: anda. */
  stoppedBecause: string | null = null;
  /** O que já subiu: o nome final → a chave e o arquivo como estava ao subir (`changed`: sobe de novo no fim). */
  private readonly uploaded = new Map<string, { readonly key: string; readonly signature: string }>();
  /** As posições (0, 1, 2…) na fila, em ordem. */
  private readonly queue: number[] = [];
  private working: Promise<void> | null = null;
  /** O frame da vez esperando os arquivos pararem. */
  private settle: { readonly position: number; readonly signature: string; readonly since: number } | null = null;
  /** Os que terminaram pelos 5 s parados, com os arquivos daquela hora: conferidos quando o C4D passa adiante. */
  private readonly unconfirmed = new Map<number, string>();
  /** Quantas vezes seguidas o servidor não respondeu (0: respondendo). */
  private unanswered = 0;
  /** O render acabou (`finish`): sem resposta do servidor, a fila não espera mais. */
  private finishing = false;
  /** Acorda a espera pelo servidor (o fim do render não espera 30 s à toa). */
  private readonly wake = new AbortController();

  constructor(private readonly options: LiveFramesOptions) {}

  /**
   * Uma volta do vigia (a cada 2 s, e na hora em que o log diz que um frame começou): decide quais
   * frames terminaram e põe na fila. Volta logo: a fila anda sozinha, sem segurar o vigia.
   */
  async poll(withImage: ReadonlySet<number>, lastStarted: number | null): Promise<void> {
    if (this.stoppedBecause !== null) return;
    try {
      await this.decide(withImage, lastStarted);
    } catch (error) {
      this.stop(`could not read the output folder (${describe(error)})`, 'warn');
    }
  }

  private async decide(withImage: ReadonlySet<number>, lastStarted: number | null): Promise<void> {
    const { frames, files } = this.options;
    let lastWithImage = -1;
    for (let i = frames.length - 1; i >= 0; i -= 1) {
      if (withImage.has(frames[i] as number)) {
        lastWithImage = i;
        break;
      }
    }
    // O C4D já passou deste frame: começou um depois dele, ou um depois dele já tem imagem.
    const movedOn = (position: number): boolean => position < lastWithImage || (lastStarted !== null && lastStarted > (frames[position] as number));

    for (const [position, signature] of [...this.unconfirmed]) {
      if (!movedOn(position)) continue;
      this.unconfirmed.delete(position);
      if (filesSignature(await frameFiles(files, frames[position] as number)) !== signature) this.enqueue(position);
    }

    while (this.decided < frames.length && withImage.has(frames[this.decided] as number)) {
      const position = this.decided;
      if (movedOn(position)) {
        this.accept(position, null);
        continue;
      }
      const signature = filesSignature(await frameFiles(files, frames[position] as number));
      const now = Date.now();
      if (this.settle === null || this.settle.position !== position || this.settle.signature !== signature) {
        this.settle = { position, signature, since: now };
        return;
      }
      if (now - this.settle.since < this.options.settleMs) return;
      this.accept(position, signature);
    }
  }

  private accept(position: number, settledSignature: string | null): void {
    this.decided = position + 1;
    this.settle = null;
    if (settledSignature !== null) this.unconfirmed.set(position, settledSignature);
    this.enqueue(position);
  }

  private enqueue(position: number): void {
    if (this.stoppedBecause !== null) return;
    if (!this.queue.includes(position)) {
      this.queue.push(position);
      this.queue.sort((a, b) => a - b);
    }
    this.working ??= this.work();
  }

  private async work(): Promise<void> {
    try {
      while (this.queue.length > 0 && this.stoppedBecause === null && !this.options.signal.aborted) {
        const position = this.queue[0] as number;
        if ((await this.send(position)) === 'sent') {
          this.queue.shift();
          continue;
        }
        // O servidor não respondeu: o frame fica na frente da fila, e a fila espera por ele.
        if (this.finishing) {
          this.stop(`the server did not answer for frame ${this.options.frames[position] ?? '?'}; it and the next ones go at the end of the task`, 'warn');
          return;
        }
        await sleep(backoffDelay(this.unanswered, this.options.serverBackoff ?? { baseMs: 5000, maxMs: 30_000 }), AbortSignal.any([this.options.signal, this.wake.signal]));
      }
    } finally {
      this.working = null;
    }
  }

  /**
   * Sobe o que mudou (ou falta) de um frame e registra o frame. Nunca lança: `sent`, ou `unanswered`
   * (o servidor não respondeu, e o frame espera); os outros erros param a fila.
   */
  private async send(position: number): Promise<'sent' | 'unanswered' | 'stopped'> {
    const { api, taskId, label, logger, frames, signal } = this.options;
    const frame = frames[position] as number;
    const started = Date.now();
    try {
      const files = await frameFiles(this.options.files, frame);
      const todo = files.filter((file) => this.uploaded.get(file.name)?.signature !== fileSignature(file));
      if (files.length === 0 || (todo.length === 0 && position < this.saved)) return 'sent';
      if (todo.length > 0) {
        const done = await uploadOutputs({
          api,
          taskId,
          jobDir: this.options.files.jobDir,
          files: todo.map((file) => ({ name: file.name, bytes: file.bytes, frame, key: null, source: file.source })),
          signal,
          ...(this.options.attempts === undefined ? {} : { attempts: this.options.attempts }),
          ...(this.options.fetch === undefined ? {} : { fetch: this.options.fetch }),
          onRetry: (name, error) => logger.warn(`${label}: upload of ${name} failed (${describe(error)}); trying again`),
        });
        const keys = new Map(done.map((file) => [file.name, file.key]));
        for (const file of todo) {
          const key = keys.get(file.name);
          if (key === undefined || key === null) continue;
          // Conferido DEPOIS de subir: mudou no meio, não estava pronto — sobe de novo no fim da tarefa.
          const now = await stat(file.source).then((info) => fileSignature({ bytes: info.size, mtimeMs: info.mtimeMs }), () => 'gone');
          if (now !== fileSignature(file)) logger.warn(`${label}: ${file.name} changed while it was uploading; it goes again at the end of the task`);
          this.uploaded.set(file.name, { key, signature: now === fileSignature(file) ? now : 'changed' });
        }
      }
      const register = files.flatMap((file) => {
        const up = this.uploaded.get(file.name);
        return up === undefined ? [] : [{ name: file.name, bytes: file.bytes, key: up.key }];
      });
      // O tempo do frame (marco 8): o servidor guarda para o artista ver o frame que demora.
      const timing = this.options.timing?.(frame) ?? null;
      const times = timing === null ? {} : { seconds: timing.seconds, redshiftSeconds: timing.redshiftSeconds };
      const reply = await retry(() => api.saveFrame(taskId, { frame, files: register, ...times }), { isRetryable, maxAttempts: 6, backoff: this.options.serverBackoff ?? { baseMs: 1000, maxMs: 30_000 }, signal });
      this.saved = Math.max(this.saved, reply.framesSaved);
      if (this.unanswered > 0) logger.info(`${label}: the server answers again; the frames that waited are going now`);
      this.unanswered = 0;
      const kb = Math.round(todo.reduce((sum, file) => sum + file.bytes, 0) / 1024);
      logger.info(`${label}: frame ${frame} is on the farm (${todo.length} file${todo.length === 1 ? '' : 's'}, ${kb} KB, ${Math.round((Date.now() - started) / 100) / 10} s)`);
      return 'sent';
    } catch (error) {
      if (signal.aborted) this.stop('the task stopped', null);
      else if (isServerVerdict(error)) this.stop(`the server takes no more frames of this task (${describe(error)})`, 'info');
      else if (isRetryable(error)) {
        // O servidor não respondeu (a rede, um 5xx, o tempo esgotado): o frame espera, e não se perde.
        this.unanswered += 1;
        if (this.unanswered === 1) logger.warn(`${label}: the server is not answering (${describe(error)}); frame ${frame} and the next ones wait and go when it is back`);
        return 'unanswered';
      } else this.stop(`frame ${frame} could not go to the farm now (${describe(error)}); it and the next ones go at the end of the task`, 'warn');
      return 'stopped';
    }
  }

  private stop(why: string, level: 'info' | 'warn' | null): void {
    if (this.stoppedBecause !== null) return;
    this.stoppedBecause = why;
    this.queue.length = 0;
    if (level !== null) this.options.logger[level](`${this.options.label}: ${why}`);
  }

  /**
   * O render acabou (o C4D saiu, morreu ou cedeu): a última volta do vigia (o frame que terminou
   * porque o seguinte começou) e a fila até o fim. Depois disto, nada mais sobe por aqui: o resto vai
   * no `complete` (ou no `yield`), e numa falha os registrados ficam e o resto volta para a fila.
   */
  async finish(withImage: ReadonlySet<number>, lastStarted: number | null): Promise<void> {
    await this.poll(withImage, lastStarted);
    // Esperando o servidor: tenta mais uma vez agora, e sem resposta entrega o resto ao fim da tarefa.
    this.finishing = true;
    this.wake.abort();
    while (this.working !== null) await this.working;
    this.stop('the render ended', null);
  }

  /** A tarefa parou (o servidor mandou, o agente vai sair): larga a fila e espera o upload da vez parar. */
  async close(): Promise<void> {
    this.stop('the task stopped', null);
    this.wake.abort();
    while (this.working !== null) await this.working;
  }

  /**
   * O fim da tarefa: dos arquivos que vão no `complete` (ou no `yield`), os que já subiram ao vivo e
   * não mudaram desde então (vão com a chave de lá) e os que ainda têm que subir.
   */
  async split(jobDir: string, files: readonly OutputFileReport[]): Promise<{ readonly ready: OutputFileReport[]; readonly todo: OutputFileReport[] }> {
    const ready: OutputFileReport[] = [];
    const todo: OutputFileReport[] = [];
    for (const file of files) {
      const up = this.uploaded.get(file.name);
      const now = up === undefined ? null : await stat(join(jobDir, ...file.name.split('/'))).then((info) => fileSignature({ bytes: info.size, mtimeMs: info.mtimeMs }), () => null);
      if (up !== undefined && now !== null && now === up.signature && now.startsWith(`${file.bytes}:`)) ready.push({ ...file, key: up.key });
      else todo.push(file);
    }
    return { ready, todo };
  }
}
