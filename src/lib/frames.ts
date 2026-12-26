/**
 * A LISTA DE FRAMES — o que o artista digita e o que o Cinema 4D recebe.
 *
 * O ARTISTA ESCREVE como no Deadline: itens separados por vírgula, cada um sendo
 *   `N`       um frame                         `12`
 *   `A-B`     do A ao B, inclusive             `1-250`
 *   `A-BxS`   do A ao B, de S em S (S ≥ 1)     `1-250x5`  →  1, 6, 11 … 246
 * Espaço não conta (`1 - 10, 15` é `1-10,15`), número pode ser negativo (`-10--1`, `-5-5`) e a
 * ordem e a repetição não importam: o resultado sai ordenado e sem repetição. Espaço ENTRE dois
 * números (`1 10`) é erro, e não `110`: quem separa itens é a vírgula, e juntar os dígitos em
 * silêncio mandaria a farm renderizar o frame errado.
 *
 * O C4D RECEBE `Commandline -frame start end step`: cada tarefa da farm é um pedaço da lista que
 * é uma progressão aritmética. `chunkFrames` corta a lista nesses pedaços.
 *
 * Os erros são `ValidationError` (422) com a frase pronta para a tela, em inglês, apontando o
 * item que não serviu.
 *
 * Domínio puro: nada de Next, banco ou relógio. O painel, o worker e o agente usam o mesmo.
 */

import { ValidationError } from '@/lib/errors';

/** O teto de frames de um job. Mais que isso é engano de digitação, não um job. */
export const MAX_FRAMES = 100_000;

/** O maior número de frame aceito, em módulo (nove dígitos). */
export const MAX_FRAME_NUMBER = 999_999_999;

/** Uma tarefa da farm: o que o C4D recebe em `-frame start end step`. */
export interface FrameTask {
  readonly start: number;
  readonly end: number;
  readonly step: number;
}

/** Um trecho da lista que é progressão aritmética (com `count` frames). */
interface Run extends FrameTask {
  readonly count: number;
}

const NUMBERS = new Intl.NumberFormat('en-US');

function invalid(message: string): ValidationError {
  return new ValidationError(message, [{ path: 'frames', message, code: 'invalid_frames' }]);
}

const tooMany = (): ValidationError =>
  invalid(`Too many frames: a job can have at most ${NUMBERS.format(MAX_FRAMES)}. Split the list into more than one job.`);

// ─────────────────────────────── Ler ───────────────────────────────

/** `12` · `1-100` · `1-100x2`, já sem espaço. Negativo entra pelo `-?` de cada número. */
const ITEM = /^(-?\d+)(?:-(-?\d+)(?:[xX](\d+))?)?$/;

/** O traço que o macOS e os documentos trocam pelo hífen (en dash, em dash, sinal de menos). */
const DASHES = /[‒–—−]/gu;

const SAMPLE = 'Use a frame (12), a range (1-100) or a range with a step (1-100x2).';

/** Um número de frame, com o teto de nove dígitos. `-0` vira `0`. */
function frameNumber(text: string, item: string): number {
  const value = Number(text);
  if (!Number.isSafeInteger(value) || Math.abs(value) > MAX_FRAME_NUMBER) {
    throw invalid(`Frame ${text} in "${item}" is out of range. Frames go from -${MAX_FRAME_NUMBER} to ${MAX_FRAME_NUMBER}.`);
  }
  return value === 0 ? 0 : value;
}

/** Um item da lista, já sem espaço, como um trecho aritmético. */
function parseItem(item: string): Run {
  const match = ITEM.exec(item);
  if (match === null) {
    if (/^-?\d+[xX]\d*$/u.test(item)) throw invalid(`"${item}" has a step but no range. A step goes with a range, like 1-100x2.`);
    throw invalid(`"${item}" is not a frame or a range. ${SAMPLE}`);
  }
  const [, first = '', second, stepText] = match;
  const start = frameNumber(first, item);
  if (second === undefined) return { start, end: start, step: 1, count: 1 };

  const end = frameNumber(second, item);
  if (end < start) throw invalid(`The range "${item}" goes backwards. Write it as "${end}-${start}${stepText === undefined ? '' : `x${stepText}`}".`);
  const step = stepText === undefined ? 1 : Number(stepText);
  if (!Number.isSafeInteger(step) || step < 1) throw invalid(`The step in "${item}" has to be a whole number of at least 1.`);
  return { start, end, step, count: Math.floor((end - start) / step) + 1 };
}

/**
 * O texto do artista → os frames, ordenados e sem repetição. Lança `ValidationError` com uma
 * frase que diz o que corrigir.
 */
export function parseFrames(input: string): number[] {
  if (typeof input !== 'string' || input.trim() === '') throw invalid('Enter the frames to render, like 1-100.');
  const items = input.replace(DASHES, '-').split(',');
  if (items.length > MAX_FRAMES) throw tooMany();

  const frames = new Set<number>();
  for (const raw of items) {
    if (raw.trim() === '') throw invalid('The frame list has an empty item. Check for an extra comma.');
    if (/\d\s+\d/u.test(raw)) throw invalid(`"${raw.trim()}" has a space between two numbers. Separate frames with commas, like 1, 10.`);
    const run = parseItem(raw.replace(/\s+/gu, ''));
    if (run.count > MAX_FRAMES) throw tooMany();
    for (let k = 0; k < run.count; k += 1) {
      frames.add(run.start + k * run.step);
      if (frames.size > MAX_FRAMES) throw tooMany();
    }
  }
  return [...frames].sort((a, b) => a - b);
}

// ─────────────────────────────── Escrever ───────────────────────────────

/** Os frames ordenados e sem repetição. Não inteiro é erro de quem chamou. */
function normalize(frames: readonly number[]): number[] {
  for (const frame of frames) {
    if (!Number.isSafeInteger(frame)) throw invalid(`Frames have to be whole numbers; got ${String(frame)}.`);
  }
  return [...new Set(frames.map((frame) => (frame === 0 ? 0 : frame)))].sort((a, b) => a - b);
}

/** O custo de escrever um começo de lista: caracteres, e depois pedaços (menos é melhor). */
interface Cost {
  readonly chars: number;
  readonly pieces: number;
}

const better = (a: Cost, b: Cost): boolean => a.chars < b.chars || (a.chars === b.chars && a.pieces < b.pieces);

const digits = (value: number): number => String(value).length;

/**
 * A lista ordenada → os trechos aritméticos que a escrevem com MENOS caracteres.
 *
 * "O menor texto" aqui é entre os que escrevem os frames EM ORDEM, cada pedaço sendo `N`, `A-B`
 * ou `A-BxS` e sem dois pedaços se cruzarem (é o jeito que a pessoa lê e escreve). Guloso não
 * basta: em `8,9,10,12,14…20` o 10 tem que ir para o trecho de 2 em 2 (`8-9,10-20x2`, 11
 * caracteres), e não ficar no primeiro (`8-10,12-20x2`, 12).
 *
 * É uma programação dinâmica em O(n): o melhor custo até o frame j vem do frame sozinho ou do fim
 * de um trecho que começou em algum i < j. Os i possíveis são os do trecho de passo constante que
 * termina em j, e o custo de "abrir em i" não depende de j — então basta guardar o melhor deles
 * enquanto o passo não muda.
 *
 * Empates: com os mesmos caracteres, ganha o texto de MENOS pedaços (`1-2`, e não `1,2`; é o que
 * deixa `chunkFrames` com menos tarefas); com os mesmos pedaços, o trecho que começa MAIS TARDE
 * (`1-3,5-9x2`, e não `1-2,3-9x2`: a corrida de 1 em 1 fica inteira).
 */
function frameRuns(frames: readonly number[]): Run[] {
  const n = frames.length;
  if (n === 0) return [];
  const at = (index: number): number => frames[index] as number;

  const best: Cost[] = [{ chars: 0, pieces: 0 }];
  const from: number[] = [0];
  const cost = (index: number): Cost => best[index] as Cost;
  // Abrir um trecho no frame i: o que vem antes, a vírgula e o primeiro número.
  const open = (index: number): Cost => ({ chars: cost(index).chars + (index > 0 ? 1 : 0) + digits(at(index)), pieces: cost(index).pieces + 1 });

  let step = Number.NaN;
  let window: Cost = { chars: 0, pieces: 0 };
  let windowFrom = 0;
  for (let j = 0; j < n; j += 1) {
    let choice = open(j);
    let start = j;
    if (j > 0) {
      const gap = at(j) - at(j - 1);
      const candidate = open(j - 1);
      if (gap !== step || !better(window, candidate)) {
        if (gap !== step) step = gap;
        window = candidate;
        windowFrom = j - 1;
      }
      // `-` no trecho de 1 em 1; `-` e `xS` no trecho com passo.
      const run: Cost = { chars: window.chars + (gap === 1 ? 1 : 2 + digits(gap)) + digits(at(j)), pieces: window.pieces };
      if (!better(choice, run)) {
        choice = run;
        start = windowFrom;
      }
    }
    best.push(choice);
    from.push(start);
  }

  const runs: Run[] = [];
  for (let end = n; end > 0; ) {
    const first = from[end] as number;
    const count = end - first;
    runs.push({ start: at(first), end: at(end - 1), step: count === 1 ? 1 : at(first + 1) - at(first), count });
    end = first;
  }
  return runs.reverse();
}

function token(run: Run): string {
  if (run.count === 1) return String(run.start);
  return run.step === 1 ? `${run.start}-${run.end}` : `${run.start}-${run.end}x${run.step}`;
}

/**
 * Os frames → o texto mais curto que os descreve (`1-10,15,20-30x2`), no formato que
 * `parseFrames` lê de volta. Aceita a lista em qualquer ordem e com repetição. Lista vazia é `''`.
 */
export function formatFrames(frames: readonly number[]): string {
  return frameRuns(normalize(frames)).map(token).join(',');
}

// ─────────────────────────────── Cortar em tarefas ───────────────────────────────

/**
 * Os frames → as tarefas da farm, cada uma com no máximo `size` frames e escrita como
 * `{ start, end, step }` para o `Commandline -frame start end step` do C4D.
 *
 * Os trechos são os mesmos de `formatFrames` (cada tarefa é um pedaço do que a tela mostra), e
 * cada trecho é cortado em pedaços de `size`, como o "chunk size" do Deadline: `1-25` com 10 dá
 * `1-10`, `11-20` e `21-25`. Uma tarefa de um frame só sai com `step` 1.
 */
export function chunkFrames(frames: readonly number[], size: number): FrameTask[] {
  if (!Number.isSafeInteger(size) || size < 1) throw invalid(`The chunk size has to be a whole number of at least 1; got ${String(size)}.`);
  const tasks: FrameTask[] = [];
  for (const run of frameRuns(normalize(frames))) {
    for (let first = 0; first < run.count; first += size) {
      const last = Math.min(first + size, run.count) - 1;
      const start = run.start + first * run.step;
      const end = run.start + last * run.step;
      tasks.push({ start, end, step: start === end ? 1 : run.step });
    }
  }
  return tasks;
}
