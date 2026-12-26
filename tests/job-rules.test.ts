import { describe, expect, it } from 'vitest';

import { ConflictError, ValidationError } from '@/lib/errors';
import { buildFramesView, formatDuration, machineLabel, taskFrames } from '@/lib/jobs/frames-view';
import { ago, framesProgressLabel, JOB_STATUS_TONE, progressFraction, taskTone } from '@/lib/jobs/labels';
import {
  canEditPriority,
  canTakeAction,
  EMPTY_TALLY,
  isClaimable,
  requireAction,
  requirePriorityEditable,
  settleJob,
  statusOnResume,
  statusOnRetry,
  tallyTotal,
  type JobClock,
  type RenderTally,
} from '@/lib/jobs/status';
import { frameRangeLabel, planRenderTasks, PROBE_INDEX } from '@/lib/jobs/tasks';

const NOW = new Date('2026-10-12T15:00:00Z');
const EARLIER = new Date('2026-10-12T14:00:00Z');

const tally = (parts: Partial<RenderTally>): RenderTally => ({ ...EMPTY_TALLY, ...parts });
const job = (status: JobClock['status'], startedAt: Date | null = null): JobClock => ({ status, startedAt, finishedAt: null });

function conflict(run: () => void): ConflictError {
  try {
    run();
  } catch (error) {
    if (error instanceof ConflictError) return error;
    throw error;
  }
  throw new Error('expected a ConflictError');
}

// ─────────────────────────────── o nascer das tarefas ───────────────────────────────

describe('planRenderTasks — the tasks a job is born with', () => {
  it('cuts the frames in chunks, numbered after the probe', () => {
    expect(planRenderTasks([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25], 10)).toEqual([
      { index: 1, frameStart: 1, frameEnd: 10, frameStep: 1, frameCount: 10 },
      { index: 2, frameStart: 11, frameEnd: 20, frameStep: 1, frameCount: 10 },
      { index: 3, frameStart: 21, frameEnd: 25, frameStep: 1, frameCount: 5 },
    ]);
    expect(PROBE_INDEX).toBe(0);
  });

  it('keeps steps and single frames', () => {
    expect(planRenderTasks([1, 3, 5, 7, 100], 2)).toEqual([
      { index: 1, frameStart: 1, frameEnd: 3, frameStep: 2, frameCount: 2 },
      { index: 2, frameStart: 5, frameEnd: 7, frameStep: 2, frameCount: 2 },
      { index: 3, frameStart: 100, frameEnd: 100, frameStep: 1, frameCount: 1 },
    ]);
  });

  it('counts 241 frames as 25 tasks of 10 (the CENA04 range)', () => {
    const frames = Array.from({ length: 241 }, (_, i) => 120 + i);
    const tasks = planRenderTasks(frames, 10);
    expect(tasks).toHaveLength(25);
    expect(tasks.reduce((sum, task) => sum + task.frameCount, 0)).toBe(241);
    expect(tasks.at(-1)).toEqual({ index: 25, frameStart: 360, frameEnd: 360, frameStep: 1, frameCount: 1 });
  });

  it('refuses a chunk size out of range', () => {
    expect(() => planRenderTasks([1, 2], 0)).toThrow(ValidationError);
    expect(() => planRenderTasks([1, 2], 1001)).toThrow('Frames per task goes from 1 to 1000.');
  });

  it('writes a task range for the screen', () => {
    expect(frameRangeLabel(21, 30, 1)).toBe('21-30');
    expect(frameRangeLabel(7, 7, 1)).toBe('7');
    expect(frameRangeLabel(1, 99, 2)).toBe('1-99x2');
  });
});

// ─────────────────────────────── o status do job ───────────────────────────────

describe('settleJob — the job after a task changes', () => {
  it('starts rendering when a render task runs, and stamps startedAt once', () => {
    expect(settleJob(job('QUEUED'), tally({ queued: 4, running: 1 }), false, NOW)).toEqual({ status: 'RENDERING', startedAt: NOW, finishedAt: null });
    expect(settleJob(job('QUEUED', EARLIER), tally({ running: 1 }), false, NOW).startedAt).toBe(EARLIER);
  });

  it('stays QUEUED while nothing runs (frames from the scene: waiting for the probe)', () => {
    const queued = job('QUEUED');
    expect(settleJob(queued, EMPTY_TALLY, false, NOW)).toBe(queued);
    expect(settleJob(queued, tally({ queued: 3 }), false, NOW)).toBe(queued);
  });

  it('does not flip back to QUEUED between two tasks', () => {
    const rendering = job('RENDERING', EARLIER);
    expect(settleJob(rendering, tally({ queued: 2, done: 1 }), false, NOW)).toBe(rendering);
  });

  it('settles DONE when every render task is done, and FAILED when one failed for good', () => {
    expect(settleJob(job('RENDERING', EARLIER), tally({ done: 5 }), false, NOW)).toEqual({ status: 'DONE', startedAt: EARLIER, finishedAt: NOW });
    expect(settleJob(job('RENDERING', EARLIER), tally({ done: 4, failed: 1 }), false, NOW)).toEqual({ status: 'FAILED', startedAt: EARLIER, finishedAt: NOW });
  });

  it('waits for the running tasks before settling', () => {
    const rendering = job('RENDERING', EARLIER);
    expect(settleJob(rendering, tally({ done: 3, failed: 1, running: 1 }), false, NOW)).toBe(rendering);
  });

  it('settles a paused job too: there is nothing left to resume', () => {
    expect(settleJob(job('PAUSED', EARLIER), tally({ done: 2 }), false, NOW).status).toBe('DONE');
    expect(settleJob(job('PAUSED', EARLIER), tally({ queued: 1, done: 2 }), false, NOW).status).toBe('PAUSED');
  });

  it('fails the job at once when the probe failed for good ("Couldn\'t read the scene")', () => {
    expect(settleJob(job('QUEUED'), tally({ queued: 5 }), true, NOW)).toEqual({ status: 'FAILED', startedAt: null, finishedAt: NOW });
    expect(settleJob(job('DRAFT'), EMPTY_TALLY, true, NOW).status).toBe('FAILED');
  });

  it('never moves a job that is done or canceled', () => {
    const done = job('DONE');
    const canceled = job('CANCELED');
    expect(settleJob(done, tally({ failed: 1 }), true, NOW)).toBe(done);
    expect(settleJob(canceled, tally({ canceled: 3 }), false, NOW)).toBe(canceled);
  });

  it('leaves a draft alone while its probe has not failed', () => {
    const draft = job('DRAFT');
    expect(settleJob(draft, EMPTY_TALLY, false, NOW)).toBe(draft);
  });

  it('counts the tally', () => {
    expect(tallyTotal(tally({ queued: 1, running: 2, done: 3, failed: 4, canceled: 5 }))).toBe(15);
  });
});

describe('pause, resume and retry', () => {
  it('resumes to RENDERING when something already ran, QUEUED when not', () => {
    expect(statusOnResume(tally({ queued: 3, done: 1 }))).toBe('RENDERING');
    expect(statusOnResume(tally({ running: 1 }))).toBe('RENDERING');
    expect(statusOnResume(tally({ queued: 3 }))).toBe('QUEUED');
  });

  it('sends a failed job back to QUEUED, or to DRAFT if it was never sent', () => {
    expect(statusOnRetry({ status: 'FAILED', submittedAt: EARLIER })).toBe('QUEUED');
    expect(statusOnRetry({ status: 'FAILED', submittedAt: null })).toBe('DRAFT');
    expect(statusOnRetry({ status: 'RENDERING', submittedAt: EARLIER })).toBe('RENDERING');
  });

  it('offers each action only where it makes sense', () => {
    expect(canTakeAction('submit', { status: 'DRAFT', failedTasks: 0 })).toBe(true);
    expect(canTakeAction('submit', { status: 'QUEUED', failedTasks: 0 })).toBe(false);
    expect(canTakeAction('pause', { status: 'RENDERING', failedTasks: 0 })).toBe(true);
    expect(canTakeAction('pause', { status: 'PAUSED', failedTasks: 0 })).toBe(false);
    expect(canTakeAction('resume', { status: 'PAUSED', failedTasks: 0 })).toBe(true);
    expect(canTakeAction('cancel', { status: 'FAILED', failedTasks: 1 })).toBe(true);
    expect(canTakeAction('cancel', { status: 'DONE', failedTasks: 0 })).toBe(false);
    expect(canTakeAction('retry', { status: 'FAILED', failedTasks: 1 })).toBe(true);
    expect(canTakeAction('retry', { status: 'FAILED', failedTasks: 0 })).toBe(false);
    expect(canTakeAction('retry', { status: 'CANCELED', failedTasks: 2 })).toBe(false);
  });

  it('refuses with a 409 that says why', () => {
    expect(conflict(() => requireAction('submit', { status: 'RENDERING', failedTasks: 0 })).reason).toBe('JOB_ALREADY_SUBMITTED');
    expect(conflict(() => requireAction('pause', { status: 'DONE', failedTasks: 0 })).message).toBe('This job is already done.');
    expect(conflict(() => requireAction('resume', { status: 'QUEUED', failedTasks: 0 })).reason).toBe('JOB_NOT_PAUSED');
    expect(conflict(() => requireAction('cancel', { status: 'CANCELED', failedTasks: 0 })).message).toBe('This job was canceled.');
    expect(conflict(() => requireAction('retry', { status: 'RENDERING', failedTasks: 0 })).message).toBe('Nothing failed in this job.');
    expect(conflict(() => requireAction('pause', { status: 'DRAFT', failedTasks: 0 })).status).toBe(409);
  });

  it('lets the priority change until the job is done or canceled', () => {
    expect(canEditPriority('PAUSED')).toBe(true);
    expect(canEditPriority('DONE')).toBe(false);
    expect(() => requirePriorityEditable('CANCELED')).toThrow(ConflictError);
  });
});

describe('isClaimable — the same rule as the claim SQL', () => {
  it('lets the probe of a draft run, but not its renders', () => {
    expect(isClaimable('PROBE', 'DRAFT')).toBe(true);
    expect(isClaimable('RENDER', 'DRAFT')).toBe(false);
  });

  it('hands out nothing of a paused, done, failed or canceled job', () => {
    for (const status of ['PAUSED', 'DONE', 'FAILED', 'CANCELED'] as const) {
      expect(isClaimable('PROBE', status)).toBe(false);
      expect(isClaimable('RENDER', status)).toBe(false);
    }
    expect(isClaimable('RENDER', 'QUEUED')).toBe(true);
    expect(isClaimable('RENDER', 'RENDERING')).toBe(true);
  });
});

// ─────────────────────────────── as palavras da tela ───────────────────────────────

describe('labels', () => {
  it('writes the list progress', () => {
    expect(framesProgressLabel(120, 241, true)).toBe('120 / 241 frames');
    expect(framesProgressLabel(0, 1, true)).toBe('0 / 1 frame');
    expect(framesProgressLabel(0, 0, false)).toBe('Frames after the analysis');
    expect(progressFraction(120, 240)).toBe(0.5);
    expect(progressFraction(5, 0)).toBe(0);
    expect(progressFraction(300, 240)).toBe(1);
  });

  it('says how long ago, short', () => {
    expect(ago(null, NOW)).toBe('—');
    expect(ago(new Date(NOW.getTime() - 5_000), NOW)).toBe('just now');
    expect(ago(new Date(NOW.getTime() - 40_000), NOW)).toBe('40 s ago');
    expect(ago(new Date(NOW.getTime() - 5 * 60_000), NOW)).toBe('5 min ago');
    expect(ago(new Date(NOW.getTime() - 3 * 3_600_000), NOW)).toBe('3 h ago');
    expect(ago(new Date('2026-10-01T15:00:00Z'), NOW)).toBe('Oct 1');
  });

  it('colors by state: moving, done, failed, retried', () => {
    expect(JOB_STATUS_TONE.RENDERING).toBe('brand');
    expect(JOB_STATUS_TONE.DONE).toBe('positive');
    expect(JOB_STATUS_TONE.FAILED).toBe('destructive');
    expect(taskTone('QUEUED', 0)).toBe('neutral');
    expect(taskTone('QUEUED', 1)).toBe('caution');
    expect(taskTone('RUNNING', 2)).toBe('brand');
  });
});

describe('the frames list (marco 8)', () => {
  it('writes durations the way people read them', () => {
    expect(formatDuration(42.4)).toBe('42 s');
    expect(formatDuration(1330)).toBe('22 min 10 s');
    expect(formatDuration(3900)).toBe('1 h 05 min');
    expect(formatDuration(-3)).toBe('0 s');
    expect(machineLabel('TOWER-02', 1, true)).toBe('TOWER-02 · GPU 1');
    expect(machineLabel('TOWER-02', 0, false)).toBe('TOWER-02');
    expect(machineLabel(null, 0, true)).toBeNull();
    expect(taskFrames(1, 9, 4)).toEqual([1, 5, 9]);
  });

  it('a frame saved with 0 s (the repeated Linux line, agent 0.15.1) takes the time from the task timings, or shows —', () => {
    const now = new Date('2026-10-15T23:00:00Z');
    const attempt = { machine: 'CLOUD-01', lane: 2, startedAt: now, finishedAt: now, outcome: 'DONE', timings: { frames: [{ frame: 111, seconds: 0 }, { frame: 111, seconds: 458 }] } };
    const view = buildFramesView({
      tasks: [{ id: 't', kind: 'RENDER', index: 1, status: 'DONE', frameStart: 111, frameEnd: 112, frameStep: 1, failures: 0, lastError: null, yieldRequestedAt: null, attempts: [attempt] }],
      rendered: [111, 112].map((frame) => ({ frame, seconds: 0, machine: 'CLOUD-01', lane: 2, finishedAt: now })),
      images: [],
      now,
      lanes: true,
    });
    expect(view.groups[0]?.frames.map((row) => row.time)).toEqual(['7 min 38 s', '—']);
  });

  it('marks no frame slow with fewer than 4 measured, and the slowest only with 2 or more', () => {
    const now = new Date('2026-10-15T12:00:00Z');
    const task = (frames: number[]) => ({
      id: 't1',
      kind: 'RENDER' as const,
      index: 1,
      status: 'DONE' as const,
      frameStart: frames[0] ?? 0,
      frameEnd: frames[frames.length - 1] ?? 0,
      frameStep: 1,
      failures: 0,
      lastError: null,
      yieldRequestedAt: null,
      attempts: [],
    });
    const rendered = (seconds: number[]) => seconds.map((value, i) => ({ frame: i + 1, seconds: value, machine: 'M', lane: 0, finishedAt: now }));
    const few = buildFramesView({ tasks: [task([1, 2, 3])], rendered: rendered([10, 10, 100]), images: [], now, lanes: false });
    expect(few.groups[0]?.frames.map((row) => row.slow)).toEqual([false, false, false]);
    expect(few.groups[0]?.frames.map((row) => row.slowest)).toEqual([false, false, true]);
    const many = buildFramesView({ tasks: [task([1, 2, 3, 4])], rendered: rendered([10, 10, 10, 15]), images: [], now, lanes: false });
    expect(many.groups[0]?.frames.map((row) => row.slow)).toEqual([false, false, false, true]);
    const one = buildFramesView({ tasks: [task([1])], rendered: rendered([10]), images: [], now, lanes: false });
    expect(one.stats).toEqual({ measured: 1, average: '10 s', slowest: null });
  });
});

describe('the task table (marco 8, option C)', () => {
  const now = new Date('2026-10-15T12:00:00Z');
  const attempt = (startedAt: Date, outcome = 'RUNNING') => ({ machine: 'TOWER', lane: 0, startedAt, finishedAt: outcome === 'RUNNING' ? null : now, outcome, timings: null });
  const task = (id: string, start: number, status: 'RUNNING' | 'DONE' | 'QUEUED' | 'FAILED', extra: { failures?: number; attempts?: ReturnType<typeof attempt>[] } = {}) => ({
    id,
    kind: 'RENDER' as const,
    index: start,
    status,
    frameStart: start,
    frameEnd: start + 1,
    frameStep: 1,
    failures: extra.failures ?? 0,
    lastError: (extra.failures ?? 0) > 0 ? 'No new frame in 45 minutes' : null,
    yieldRequestedAt: null,
    attempts: extra.attempts ?? [],
  });
  const view = buildFramesView({
    tasks: [
      task('a', 0, 'RUNNING', { attempts: [attempt(new Date('2026-10-15T11:00:00Z'))] }),
      task('b', 2, 'DONE', { attempts: [attempt(new Date('2026-10-15T10:00:00Z'), 'DONE')] }),
      task('c', 4, 'QUEUED', { failures: 1 }),
      task('d', 6, 'QUEUED'),
      task('e', 8, 'QUEUED'),
    ],
    rendered: [
      { frame: 2, seconds: 60, machine: 'TOWER', lane: 0, finishedAt: now },
      { frame: 3, seconds: 600, machine: 'TOWER', lane: 0, finishedAt: now },
    ],
    images: [],
    now,
    lanes: false,
  });

  it('lists every task in frame order, all closed, and numbers every frame as a subtask, the queued ones too', () => {
    expect(view.groups.map((group) => [group.number, group.state, group.open, group.muted])).toEqual([
      [1, 'rendering', false, false],
      [2, 'done', false, false],
      [3, 'queued', false, true],
      [4, 'queued', false, true],
      [5, 'queued', false, true],
    ]);
    expect(view.groups[0]?.frames.map((row) => [row.num, row.frame, row.stateLabel, row.time, row.percent])).toEqual([
      ['1.1', 0, 'Rendering', '1 h 00 min', null],
      ['1.2', 1, 'Queued', '—', null],
    ]);
    expect(view.groups[1]).toMatchObject({ count: '2 / 2 frames', average: 'avg 5 min 30 s', when: 'took 2 h 00 min', sub: '2 frames' });
    expect(view.groups[1]?.frames.map((row) => row.num)).toEqual(['2.1', '2.2']);
    expect(view.groups[3]).toMatchObject({ count: '0 / 2 frames', when: null });
    expect(view.groups[3]?.frames.map((row) => [row.num, row.state])).toEqual([
      ['4.1', 'queued'],
      ['4.2', 'queued'],
    ]);
    expect(view.counts).toEqual({ all: 5, rendering: 1, done: 1, queued: 3, failed: 1, slow: 0 });
  });

  it('puts the failure in the popup of the "1 failure" chip', () => {
    expect(view.groups[2]).toMatchObject({ failures: 1, when: 'back in line', failure: { title: 'Failed 1 time · trying again', error: 'No new frame in 45 minutes', where: null } });
    const failed = buildFramesView({
      tasks: [{ ...task('f', 0, 'FAILED', { failures: 3, attempts: [attempt(new Date('2026-10-15T09:00:00Z'), 'FAILED')] }) }],
      rendered: [],
      images: [],
      now,
      lanes: true,
    });
    expect(failed.groups[0]?.failure).toEqual({ title: 'Failed 3 times', error: 'No new frame in 45 minutes', where: 'TOWER · GPU 0 · Oct 15, 9:00 AM' });
  });

  it('fills the bar of the frame that renders with the percent from Cinema 4D, only when it came after the frame started', () => {
    const started = new Date('2026-10-15T11:00:00Z');
    const running = (framePercentAt: Date) =>
      buildFramesView({
        tasks: [{ ...task('r', 0, 'RUNNING', { attempts: [attempt(started)] }), framePercent: 62, framePercentAt }],
        rendered: [],
        images: [],
        now,
        lanes: false,
      }).groups[0]?.frames[0]?.percent;
    expect(running(new Date('2026-10-15T11:30:00Z'))).toBe(62);
    expect(running(new Date('2026-10-15T10:59:00Z'))).toBeNull();
  });

});
