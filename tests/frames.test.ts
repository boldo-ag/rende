import { describe, expect, it } from 'vitest';

import { ValidationError } from '@/lib/errors';
import { chunkFrames, formatFrames, MAX_FRAMES, parseFrames, type FrameTask } from '@/lib/frames';

// ─────────────────────────────── ajudantes ───────────────────────────────

/** PRNG com semente (mulberry32): o teste de propriedade sai igual em toda máquina. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Um conjunto aleatório de frames, ordenado e sem repetição. */
function randomFrames(random: () => number, maxCount: number, spread: number): number[] {
  const count = 1 + Math.floor(random() * maxCount);
  const set = new Set<number>();
  for (let i = 0; i < count; i += 1) set.add(Math.floor(random() * spread) - Math.floor(spread / 4));
  return [...set].sort((a, b) => a - b);
}

/** Os frames de uma tarefa, de volta. */
function expand(task: FrameTask): number[] {
  const out: number[] = [];
  for (let frame = task.start; frame <= task.end; frame += task.step) out.push(frame);
  return out;
}

/**
 * O texto mais curto, por força bruta: todas as partições da lista em trechos aritméticos
 * contíguos. Exponencial — só serve para listas pequenas, e é o que confere a programação
 * dinâmica de `formatFrames`.
 */
function shortestLength(frames: readonly number[]): number {
  const memo = new Map<number, number>();
  const len = (n: number): number => String(n).length;
  const solve = (from: number): number => {
    if (from === frames.length) return 0;
    const known = memo.get(from);
    if (known !== undefined) return known;
    const comma = from > 0 ? 1 : 0;
    let best = comma + len(frames[from]!) + solve(from + 1);
    for (let to = from + 1; to < frames.length; to += 1) {
      const step = frames[from + 1]! - frames[from]!;
      if (frames[to]! - frames[to - 1]! !== step) break;
      const token = len(frames[from]!) + 1 + len(frames[to]!) + (step === 1 ? 0 : 1 + len(step));
      best = Math.min(best, comma + token + solve(to + 1));
    }
    memo.set(from, best);
    return best;
  };
  return solve(0);
}

function catchError(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error('expected a throw');
}

// ─────────────────────────────── parseFrames ───────────────────────────────

describe('parseFrames — what the artist types', () => {
  it('reads a single frame, a range and a stepped range', () => {
    expect(parseFrames('12')).toEqual([12]);
    expect(parseFrames('1-5')).toEqual([1, 2, 3, 4, 5]);
    expect(parseFrames('1-10x3')).toEqual([1, 4, 7, 10]);
  });

  it('stops a stepped range before it passes the end', () => {
    expect(parseFrames('1-10x4')).toEqual([1, 5, 9]);
    expect(parseFrames('1-5x10')).toEqual([1]);
  });

  it('accepts a range that starts and ends on the same frame', () => {
    expect(parseFrames('5-5')).toEqual([5]);
    expect(parseFrames('5-5x3')).toEqual([5]);
  });

  it('sorts and removes repeated frames across items', () => {
    expect(parseFrames('10,1-3,2,10')).toEqual([1, 2, 3, 10]);
    expect(parseFrames('20-30x5,1-30x10')).toEqual([1, 11, 20, 21, 25, 30]);
  });

  it('ignores spaces around every separator', () => {
    expect(parseFrames(' 1 - 10 x 2 , 15 ')).toEqual([1, 3, 5, 7, 9, 15]);
    expect(parseFrames('1,\t2,\n3')).toEqual([1, 2, 3]);
  });

  it('accepts an uppercase X for the step', () => {
    expect(parseFrames('0-4X2')).toEqual([0, 2, 4]);
  });

  it('reads negative frames, on either side of a range', () => {
    expect(parseFrames('-5')).toEqual([-5]);
    expect(parseFrames('-10--8')).toEqual([-10, -9, -8]);
    expect(parseFrames('-2-2')).toEqual([-2, -1, 0, 1, 2]);
    expect(parseFrames('-6--2x2')).toEqual([-6, -4, -2]);
    expect(parseFrames('-3, 3, -1-1')).toEqual([-3, -1, 0, 1, 3]);
  });

  it('turns -0 into 0', () => {
    const [frame] = parseFrames('-0');
    expect(Object.is(frame, 0)).toBe(true);
  });

  it('reads leading zeros as the plain number', () => {
    expect(parseFrames('007,010-012')).toEqual([7, 10, 11, 12]);
  });

  it('takes the dashes that documents and macOS put in place of a hyphen', () => {
    expect(parseFrames('1–3')).toEqual([1, 2, 3]);
    expect(parseFrames('−5—−3')).toEqual([-5, -4, -3]);
  });

  it('accepts exactly the cap, and refuses one frame more', () => {
    expect(parseFrames(`1-${MAX_FRAMES}`)).toHaveLength(MAX_FRAMES);
    expect(() => parseFrames(`0-${MAX_FRAMES}`)).toThrow(/at most 100,000/u);
  });

  it('counts the cap after removing repeats, across items', () => {
    expect(parseFrames(`1-${MAX_FRAMES},50000,1-10`)).toHaveLength(MAX_FRAMES);
    expect(() => parseFrames('1-60000,70001-130000')).toThrow(/Too many frames/u);
    expect(() => parseFrames(`1-${MAX_FRAMES},${MAX_FRAMES + 1}`)).toThrow(/Too many frames/u);
  });

  it('refuses a huge range without expanding it', () => {
    expect(() => parseFrames('-999999999-999999999')).toThrow(/Too many frames/u);
  });
});

describe('parseFrames — the errors say what to fix', () => {
  it.each([
    ['', /Enter the frames to render/u],
    ['   ', /Enter the frames to render/u],
    ['1,,2', /empty item/u],
    ['1,', /empty item/u],
    [',1', /empty item/u],
    ['abc', /"abc" is not a frame or a range/u],
    ['1-', /"1-" is not a frame or a range/u],
    ['-', /"-" is not a frame or a range/u],
    ['1-2-3', /"1-2-3" is not a frame or a range/u],
    ['1.5', /"1.5" is not a frame or a range/u],
    ['+5', /"\+5" is not a frame or a range/u],
    ['1-10x', /"1-10x" is not a frame or a range/u],
    ['1-10x-2', /"1-10x-2" is not a frame or a range/u],
    ['5x2', /"5x2" has a step but no range/u],
    ['1-10x0', /The step in "1-10x0" has to be a whole number of at least 1/u],
    ['10-1', /The range "10-1" goes backwards\. Write it as "1-10"/u],
    ['10-1x2', /Write it as "1-10x2"/u],
    ['5--3', /Write it as "-3-5"/u],
    ['1 10', /"1 10" has a space between two numbers/u],
    ['1-1 0', /"1-1 0" has a space between two numbers/u],
    ['1234567890', /Frame 1234567890 in "1234567890" is out of range/u],
    ['-1000000000-0', /out of range/u],
  ])('%j', (input, message) => {
    expect(() => parseFrames(input)).toThrow(message);
  });

  it('throws the 422 ValidationError, pointing at the frames field', () => {
    const error = catchError(() => parseFrames('10-1'));
    expect(error).toBeInstanceOf(ValidationError);
    const validation = error as ValidationError;
    expect(validation.status).toBe(422);
    expect(validation.code).toBe('VALIDATION');
    expect(validation.issues).toEqual([{ path: 'frames', message: validation.message, code: 'invalid_frames' }]);
  });

  it('refuses something that is not text', () => {
    expect(() => parseFrames(undefined as unknown as string)).toThrow(ValidationError);
    expect(() => parseFrames(42 as unknown as string)).toThrow(ValidationError);
  });
});

// ─────────────────────────────── formatFrames ───────────────────────────────

describe('formatFrames — back to the shortest text', () => {
  it('writes nothing for no frames, and the number for one', () => {
    expect(formatFrames([])).toBe('');
    expect(formatFrames([7])).toBe('7');
  });

  it('writes runs, steps and loose frames', () => {
    expect(formatFrames(parseFrames('1-10'))).toBe('1-10');
    expect(formatFrames(parseFrames('1-10,15,20-30x2'))).toBe('1-10,15,20-30x2');
    expect(formatFrames([10, 20, 30, 40])).toBe('10-40x10');
    expect(formatFrames([1, 3])).toBe('1,3');
  });

  it('takes any order and repeats', () => {
    expect(formatFrames([5, 1, 3, 3, 2, 4])).toBe('1-5');
  });

  it('prefers fewer pieces when the length ties', () => {
    expect(formatFrames([1, 2])).toBe('1-2');
    expect(formatFrames([1, 5, 9])).toBe('1-9x4');
  });

  it('keeps the earlier run whole when two splits tie', () => {
    expect(formatFrames([1, 2, 3, 5, 7, 9])).toBe('1-3,5-9x2');
  });

  it('moves a frame to the next run when that makes the text shorter', () => {
    // `8-10,12-20x2` tem 12 caracteres; `8-9,10-20x2`, 11.
    expect(formatFrames([8, 9, 10, 12, 14, 16, 18, 20])).toBe('8-9,10-20x2');
  });

  it('writes negative frames so parseFrames reads them back', () => {
    expect(formatFrames([-5, -4, -3])).toBe('-5--3');
    expect(formatFrames([-1, 0, 1])).toBe('-1-1');
    expect(formatFrames([-6, -4, -2, 0])).toBe('-6-0x2');
    expect(formatFrames([-0])).toBe('0');
  });

  it('refuses frames that are not whole numbers', () => {
    expect(() => formatFrames([1.5])).toThrow(ValidationError);
    expect(() => formatFrames([Number.NaN])).toThrow(ValidationError);
    expect(() => formatFrames([Number.POSITIVE_INFINITY])).toThrow(ValidationError);
  });

  it('writes a hundred thousand frames in one piece, fast', () => {
    const frames = parseFrames(`1-${MAX_FRAMES}`);
    const started = performance.now();
    expect(formatFrames(frames)).toBe(`1-${MAX_FRAMES}`);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('round-trips random lists through parseFrames', () => {
    const random = seeded(12_10_2026);
    for (let round = 0; round < 500; round += 1) {
      const frames = randomFrames(random, 40, round % 2 === 0 ? 60 : 4000);
      expect(parseFrames(formatFrames(frames))).toEqual(frames);
    }
  });

  it('finds the shortest text, checked by brute force on small lists', () => {
    const random = seeded(42);
    for (let round = 0; round < 400; round += 1) {
      const frames = randomFrames(random, 9, round % 3 === 0 ? 16 : 120);
      expect(formatFrames(frames).length).toBe(shortestLength(frames));
    }
  });
});

// ─────────────────────────────── chunkFrames ───────────────────────────────

describe('chunkFrames — tasks for Commandline -frame start end step', () => {
  it('makes no task for no frames', () => {
    expect(chunkFrames([], 10)).toEqual([]);
  });

  it('cuts a range like the Deadline chunk size', () => {
    expect(chunkFrames(parseFrames('1-25'), 10)).toEqual([
      { start: 1, end: 10, step: 1 },
      { start: 11, end: 20, step: 1 },
      { start: 21, end: 25, step: 1 },
    ]);
  });

  it('follows the pieces of the frame list, steps included', () => {
    expect(chunkFrames(parseFrames('1-10,15,20-30x2'), 4)).toEqual([
      { start: 1, end: 4, step: 1 },
      { start: 5, end: 8, step: 1 },
      { start: 9, end: 10, step: 1 },
      { start: 15, end: 15, step: 1 },
      { start: 20, end: 26, step: 2 },
      { start: 28, end: 30, step: 2 },
    ]);
  });

  it('keeps a whole run in one task when it fits', () => {
    expect(chunkFrames(parseFrames('1-250'), 1000)).toEqual([{ start: 1, end: 250, step: 1 }]);
    expect(chunkFrames([1, 2], 2)).toEqual([{ start: 1, end: 2, step: 1 }]);
  });

  it('gives a one-frame task the step 1', () => {
    expect(chunkFrames(parseFrames('1-9x2'), 4)).toEqual([
      { start: 1, end: 7, step: 2 },
      { start: 9, end: 9, step: 1 },
    ]);
    expect(chunkFrames(parseFrames('1-5x2'), 1)).toEqual([
      { start: 1, end: 1, step: 1 },
      { start: 3, end: 3, step: 1 },
      { start: 5, end: 5, step: 1 },
    ]);
  });

  it('works with negative frames', () => {
    expect(chunkFrames(parseFrames('-4-4'), 5)).toEqual([
      { start: -4, end: 0, step: 1 },
      { start: 1, end: 4, step: 1 },
    ]);
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])('refuses the chunk size %s', (size) => {
    expect(() => chunkFrames([1, 2, 3], size)).toThrow(ValidationError);
  });

  it('covers every frame once, with valid tasks, on random lists', () => {
    const random = seeded(3005);
    for (let round = 0; round < 300; round += 1) {
      const frames = randomFrames(random, 60, round % 2 === 0 ? 80 : 3000);
      const size = 1 + Math.floor(random() * 12);
      const tasks = chunkFrames(frames, size);
      for (const task of tasks) {
        expect(task.step).toBeGreaterThanOrEqual(1);
        expect(task.end).toBeGreaterThanOrEqual(task.start);
        expect((task.end - task.start) % task.step).toBe(0);
        expect(expand(task).length).toBeLessThanOrEqual(size);
      }
      expect(tasks.flatMap(expand)).toEqual(frames);
    }
  });
});
