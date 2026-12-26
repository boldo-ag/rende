import { describe, expect, it } from 'vitest';

import { buildFramesView, formatClock, formatHms, type AttemptInput, type ImageInput, type RenderedInput, type TaskInput } from '@/lib/jobs/frames-view';
import { frameCards, taskTiles } from '@/lib/jobs/job-board';

const now = new Date('2026-10-16T12:00:00Z');
const at = (minutes: number): Date => new Date(now.getTime() - minutes * 60_000);

function attempt(machine: string, startedAt: Date, outcome = 'RUNNING', finishedAt: Date | null = null): AttemptInput {
  return { machine, lane: 0, startedAt, finishedAt, outcome, timings: null };
}

function task(id: string, frame: number, status: TaskInput['status'], extra: Partial<TaskInput> = {}): TaskInput {
  return { id, kind: 'RENDER', index: frame, status, frameStart: frame, frameEnd: frame, frameStep: 1, failures: 0, lastError: null, yieldRequestedAt: null, attempts: [], ...extra };
}

function rendered(frame: number, seconds: number, machine = 'CLOUD-02'): RenderedInput {
  return { frame, seconds, machine, lane: 0, finishedAt: at(60 - frame) };
}

function image(frame: number, minutesAgo: number): ImageInput {
  return { frame, name: `shot${String(frame).padStart(4, '0')}.png`, url: `https://r2/shot${frame}.png`, createdAt: at(minutesAgo) };
}

describe('the job page board (16/10/2026, the 0.12.1 design)', () => {
  const probe: TaskInput = { ...task('p', 0, 'DONE'), kind: 'PROBE', frameStart: null, frameEnd: null, frameStep: null, attempts: [attempt('CLOUD-02', at(90), 'DONE', at(89))] };

  it('makes one tile per 1-frame task: the frame, the percent while it renders, the machine and the time when done', () => {
    const view = buildFramesView({
      tasks: [
        probe,
        task('t1', 1, 'DONE', { attempts: [attempt('CLOUD-02', at(80), 'DONE', at(66))] }),
        task('t2', 2, 'RUNNING', { attempts: [attempt('CLOUD-01', at(30))], framePercent: 62, framePercentAt: at(1) }),
        task('t3', 3, 'QUEUED'),
        task('t4', 4, 'FAILED', { failures: 3, lastError: 'No progress in 120 minutes', attempts: [attempt('TOWER-02', at(200), 'FAILED', at(80))] }),
        task('t5', 5, 'QUEUED', { failures: 1, lastError: 'Could not download the scene' }),
      ],
      rendered: [rendered(1, 840)],
      images: [],
      now,
      lanes: false,
    });
    const tiles = taskTiles(view);
    expect(tiles.map((tile) => [tile.label, tile.corner, tile.detail, tile.time])).toEqual([
      ['Scene', 'Done', 'CLOUD-02', null],
      ['Frame 1', 'Done', 'CLOUD-02', '00h 14min 00s'],
      ['Frame 2', '62%', 'CLOUD-01', '00h 30min 00s'],
      ['Frame 3', 'Queued', 'Waiting', null],
      ['Frame 4', 'Failed', '3 failures', null],
      ['Frame 5', 'Queued', 'Retrying, 1 failure', null],
    ]);
    expect(formatHms(4665)).toBe('01h 17min 45s');
    expect(tiles[2]).toMatchObject({ tone: 'brand', progress: 0.62 });
    expect(tiles[3]).toMatchObject({ tone: 'neutral', muted: true, tip: null });
    expect(tiles[4]?.tip).toContain('Failed 3 times: No progress in 120 minutes (TOWER-02');
    expect(tiles[5]).toMatchObject({ tone: 'caution', muted: true });
  });

  it('keeps the old 10-frame blocks readable: the range, and how many came out', () => {
    const view = buildFramesView({
      tasks: [{ ...task('b', 1, 'RUNNING', { attempts: [attempt('TOWER-01', at(100))] }), frameEnd: 10 }],
      rendered: [1, 2, 3, 4].map((frame) => rendered(frame, 600)),
      images: [],
      now,
      lanes: false,
    });
    expect(taskTiles(view)[0]).toMatchObject({ label: 'Frames 1-10', corner: '4 / 10', detail: 'TOWER-01' });
  });

  it('shows the latest frames as cards, in frame order, with the time of each and the slowest marked', () => {
    const tasks = [1, 2, 3, 4, 5].map((frame) => task(`t${frame}`, frame, 'DONE', { attempts: [attempt('CLOUD-02', at(80), 'DONE', at(10))] }));
    const view = buildFramesView({ tasks, rendered: [rendered(1, 600), rendered(2, 900), rendered(3, 1500), rendered(4, 700)], images: [], now, lanes: false });
    // O frame 5 chegou sem o tempo (um frame de antes do marco 8); o 1 chegou primeiro e fica de fora.
    const images = [image(1, 50), image(2, 40), image(3, 30), image(4, 20), image(5, 10)];
    const cards = frameCards(view, images, 4);
    expect(cards.map((card) => [card.frame, card.time, card.slowest])).toEqual([
      [2, '00:15:00', false],
      [3, '00:25:00', true],
      [4, '00:11:40', false],
      [5, '—', false],
    ]);
    // Mais de 1 hora (o #25 tem frames assim): o relógio continua curto.
    expect(formatClock(4671)).toBe('01:17:51');
    expect(formatClock(59.6)).toBe('00:01:00');
    expect(cards[0]).toMatchObject({ name: 'shot0002.png', url: 'https://r2/shot2.png' });
  });
});
