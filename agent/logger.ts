/**
 * O LOG DO AGENTE — uma linha por acontecimento, com data e hora locais e o nome da máquina entre
 * colchetes: no terminal (stdout para o normal, stderr para aviso e erro) e, quando a pasta de
 * trabalho existe, também em `<workDir>/logs/agent.log`. As mensagens são em inglês, como tudo que
 * alguém lê na torre.
 *
 * O ARQUIVO GIRA (marco 6): passou de `LOG_ROTATE_BYTES`, o `agent.log` vira `agent.1.log` (o
 * `agent.1.log` vira `agent.2.log`, e assim até `LOG_KEEP`; o mais velho sai). Numa torre ligada o
 * ano inteiro, o log não enche o disco.
 *
 * O TOKEN NUNCA APARECE: toda linha passa por `redact`, que troca qualquer coisa com cara de token
 * (`rende_m_…`) por `rende_m_[redacted]`. Nenhum código do agente loga o token de propósito — isto é
 * a defesa para o dia em que um erro de terceiro (uma URL, um cabeçalho) trouxer o token junto.
 */

import { appendFileSync, existsSync, renameSync, rmSync, statSync } from 'node:fs';

import { MACHINE_TOKEN_PREFIX } from '../src/lib/agent/protocol';

export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
  /** O nome entre colchetes: `agent` até o `hello`, depois o da máquina (`BLUE-MAC`). */
  setName(name: string): void;
  /** Passa a escrever também neste arquivo (o `agent.log` da pasta de trabalho). */
  setFile(path: string | null): void;
}

/** Onde as linhas vão parar (o terminal; nos testes, uma lista). */
export interface LogSink {
  out(line: string): void;
  err(line: string): void;
}

const TOKEN_LIKE = /rende_m_[A-Za-z0-9_-]{8,}/gu;

/** Esconde qualquer coisa com cara de token de máquina. */
export function redact(text: string): string {
  return text.replace(TOKEN_LIKE, `${MACHINE_TOKEN_PREFIX}[redacted]`);
}

/** `2026-10-13 05:40:12`, na hora local da máquina. */
export function timestamp(date: Date): string {
  const two = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`;
}

const TERMINAL: LogSink = {
  out: (line) => void process.stdout.write(line),
  err: (line) => void process.stderr.write(line),
};

/** O tamanho em que o `agent.log` gira, e quantos antigos ficam. */
export const LOG_ROTATE_BYTES = 10 * 1024 * 1024;
export const LOG_KEEP = 3;

/** `agent.log` → `agent.1.log` → `agent.2.log` …; o de número `keep` sai. */
export function rotatedName(file: string, index: number): string {
  return file.replace(/(\.log)?$/u, (ext) => `.${index}${ext === '' ? '' : ext}`);
}

/** Gira o arquivo se ele passou do tamanho. Nunca lança: o render vale mais que o log. */
export function rotateIfBig(file: string, maxBytes = LOG_ROTATE_BYTES, keep = LOG_KEEP): void {
  try {
    if (!existsSync(file) || statSync(file).size < maxBytes) return;
    rmSync(rotatedName(file, keep), { force: true });
    for (let index = keep - 1; index >= 1; index -= 1) {
      const from = rotatedName(file, index);
      if (existsSync(from)) renameSync(from, rotatedName(file, index + 1));
    }
    renameSync(file, rotatedName(file, 1));
  } catch {
    // Outro processo segurando o arquivo (o Windows não deixa renomear): tenta na próxima conferida.
  }
}

/** A cada quantas linhas o tamanho do arquivo é conferido. */
const ROTATE_CHECK_LINES = 200;

export function createLogger(sink: LogSink = TERMINAL, now: () => Date = () => new Date()): Logger {
  let name = 'agent';
  let file: string | null = null;
  let lines = 0;

  const write = (level: 'info' | 'warn' | 'error', message: string): void => {
    const prefix = level === 'info' ? '' : level === 'warn' ? 'warning: ' : 'error: ';
    const line = `${timestamp(now())} [${name}] ${prefix}${redact(message)}\n`;
    if (level === 'info') sink.out(line);
    else sink.err(line);
    if (file !== null) {
      lines += 1;
      if (lines % ROTATE_CHECK_LINES === 0) rotateIfBig(file);
      try {
        appendFileSync(file, line);
      } catch {
        // O log em arquivo é conveniência: um disco cheio não pode derrubar o render.
      }
    }
  };

  return {
    info: (message) => write('info', message),
    warn: (message) => write('warn', message),
    error: (message) => write('error', message),
    setName: (value) => {
      name = value;
    },
    setFile: (path) => {
      file = path;
      if (path !== null) rotateIfBig(path);
    },
  };
}

/** A frase de um erro qualquer, sem pilha. */
export function describe(error: unknown): string {
  if (error instanceof Error) return redact(error.message);
  return redact(String(error));
}
