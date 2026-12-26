/**
 * OS TEMPOS DE CADA FRAME (0.8.0, `agent/timings.ts`), com as linhas de um log `Debug` de verdade do
 * `Commandline` (C4D 2026.4, Redshift, este Mac, 13/10/2026), cada uma com a hora de chegada: o antes
 * e o depois do Redshift pela chegada, os números do próprio Redshift, o log `Info`, o stdout em
 * blocos (a torre) e o frame que não terminou.
 */
import { describe, expect, it } from 'vitest';

import { averageTimings, describeTimings, FrameTimer, parseC4dStamp, parseClock, parseRedshiftTime, timingLines } from '../agent/timings';
import { CompleteRequest } from '../src/lib/agent/protocol';

/** Um frame do log Debug: as linhas e o deslocamento (ms) de cada uma desde o começo do frame. */
function debugFrame(frame: number, stamp: string, profile: string, renderTime: string, offsets: { update: number; render: number; profile: number }): Array<[number, string]> {
  return [
    [0, `Rendering frame ${frame} at <${stamp}>`],
    [0, 'Rendering Phase: Setup'],
    [offsets.update, `Redshift Debug: Status: Frame ${frame}: Update Start`],
    [offsets.update + 3, 'Redshift Debug: Status: Extracting Geometry'],
    [offsets.update + 6, `Redshift Debug: Status: Frame ${frame}: Update Completed`],
    [offsets.render, `Redshift Info: Rendering frame ${frame}...`],
    [offsets.profile - 40, `Redshift Info: Rendering time: ${renderTime}s (2 device(s) used)`],
    [offsets.profile - 30, 'Rendering Phase: Finalize'],
    [offsets.profile - 20, "Redshift Debug: AOV: Saving Direct AOV 'Cryptomatte' Path '/x/rende-teste_AOV_Cryptomatte0001.exr'"],
    [offsets.profile, `Redshift Debug: Summary: Profile: ${profile}`],
  ];
}

describe('reading the times of each frame from the Commandline log', () => {
  it('parses the C4D clock and the Redshift profile clock', () => {
    expect(parseC4dStamp('Tue Oct 13 12:39:23 2026')).toBe(new Date(2026, 9, 13, 12, 39, 23).getTime());
    expect(parseC4dStamp('Sat Oct  3 08:01:02 2026')).toBe(new Date(2026, 9, 3, 8, 1, 2).getTime());
    expect(parseC4dStamp('<now>')).toBeNull();
    expect(parseClock('00:03.108')).toBe(3.108);
    expect(parseClock('01:02:03.5')).toBe(3723.5);
    expect(parseClock('abc')).toBeNull();
    // O "Rendering time" do Redshift passa a minutos e horas no frame longo (a CLOUD-01, 15/10/2026).
    expect(parseRedshiftTime('3.1s')).toBe(3.1);
    expect(parseRedshiftTime('7m:21s')).toBe(441);
    expect(parseRedshiftTime('1h:02m:03s')).toBe(3723);
    expect(parseRedshiftTime('soon')).toBeNull();
  });

  it('the Linux log: the "Rendering frame" line comes twice per frame, and the frame still gets its time (not 0 s)', () => {
    const launched = 2_000_000;
    const timer = new FrameTimer(launched, 'Info');
    const at = (seconds: number) => launched + seconds * 1000;
    // As linhas da CLOUD-01 (job #22): a mesma linha duas vezes, uma com a fase grudada.
    timer.line('Rendering frame 111 at <Thu Oct 15 22:25:27 2026>Rendering Phase: Setup', at(30));
    timer.line('Rendering frame 111 at <Thu Oct 15 22:25:27 2026>', at(30.01));
    timer.line('Redshift Info: Rendering frame 111...', at(35));
    timer.line('Redshift Info: Rendering time: 7m:21s (1 device(s) used)', at(476));
    timer.line('Rendering frame 112 at <Thu Oct 15 22:33:05 2026>', at(488));
    timer.line('Rendering frame 112 at <Thu Oct 15 22:33:05 2026>Rendering Phase: Setup', at(488.01));
    timer.line('Redshift Info: Rendering time: 7m:19s (1 device(s) used)', at(930));
    timer.line('Rendering successful: 910.2 sec.', at(940));
    const frames = timer.timings().frames;
    expect(frames.map((frame) => [frame.frame, frame.seconds, frame.redshiftSeconds])).toEqual([
      [111, 458, 441],
      [112, 452, 439],
    ]);
    expect(timer.frameTiming(111)?.seconds).toBe(458);
  });

  it('a Debug log: the Redshift numbers, and the Cinema 4D time before and after Redshift by arrival', () => {
    const launched = 1_000_000;
    const timer = new FrameTimer(launched, 'Debug');
    // O C4D abre em 4,8 s; cada frame: 0,2 s antes do Redshift, o Redshift, e ~1,5 s gravando depois.
    const frames = [
      { frame: 1, at: launched + 4800, stamp: 'Tue Oct 13 12:39:23 2026', profile: 'Update:00:00.006 (00:00.003/00:00.000/00:00.003/00:00.000) Render:00:03.108 (00:01.001/00:00.015) Output:00:00.022 Total:00:03.137', rt: '3.1' },
      { frame: 2, at: launched + 4800 + 4870, stamp: 'Tue Oct 13 12:39:28 2026', profile: 'Update:00:00.004 (00:00.001/00:00.000/00:00.002/00:00.000) Render:00:01.202 (00:00.477/00:00.012) Output:00:00.015 Total:00:01.222', rt: '1.2' },
    ];
    for (const item of frames) {
      const rsTotal = Number(/Total:00:(\d+\.\d+)/u.exec(item.profile)?.[1]) * 1000;
      for (const [offset, line] of debugFrame(item.frame, item.stamp, item.profile, item.rt, { update: 200, render: 230, profile: 200 + rsTotal })) timer.line(line, item.at + offset);
    }
    // O fim do frame 2: 0,2 + 1,222 + 1,5 s depois do começo.
    const end = (frames[1]?.at ?? 0) + 200 + 1222 + 1500;
    timer.line('Redshift Debug: Context: Unlocked:Render', end - 5);
    timer.line('Rendering successful: 7.8 sec.', end);
    const timings = timer.timings();
    expect(timings.redshiftLog).toBe('Debug');
    expect(timings.startupSeconds).toBe(4.8);
    expect(timings.frames).toEqual([
      { frame: 1, seconds: 4.87, redshiftSeconds: 3.11, extractSeconds: 0.01, aovSeconds: 0.02, beforeSeconds: 0.2, afterSeconds: 1.53 },
      { frame: 2, seconds: 2.92, redshiftSeconds: 1.2, extractSeconds: 0, aovSeconds: 0.02, beforeSeconds: 0.2, afterSeconds: 1.5 },
    ]);
    const avg = averageTimings(timings);
    expect(avg.outside).toBeCloseTo((4.87 - 3.11 + 2.92 - 1.2) / 2, 5);
    expect(describeTimings(timings)).toBe(
      'timing (Redshift log Debug): opening 4.8 s; 2 frames, 3.9 s per frame = Redshift 2.2 s + outside Redshift 1.7 s (Cinema 4D before Redshift 0.2 s, Redshift scene extraction 0 s, Redshift AOV writing 0 s, Cinema 4D after Redshift 1.5 s)',
    );
    expect(timingLines(timings)[0]).toBe('frame 1: 4.9 s = Redshift 3.1 s + outside 1.8 s (before 0.2 s, extraction 0 s, AOV writing 0 s, after 1.5 s)');
    // Vai no `complete` (e o servidor de antes ignora o campo).
    expect(CompleteRequest.parse({ framesDone: 2, renderSeconds: 12, timings }).timings).toEqual(timings);
  });

  it('an Info log: the Redshift render time, and before/after include the extraction and the AOV writing', () => {
    const timer = new FrameTimer(0, 'Info');
    timer.line('Rendering frame 7 at <Tue Oct 13 12:00:00 2026>', 10_000);
    timer.line('Redshift Info: Rendering frame 7...', 13_000);
    timer.line('Redshift Info: Rendering time: 56.2s (2 device(s) used)', 69_200);
    timer.line('Rendering frame 8 at <Tue Oct 13 12:01:19 2026>', 89_000);
    timer.line('Redshift Info: Rendering frame 8...', 92_000);
    // O C4D morreu no meio do frame 8: ele não conta.
    const timings = timer.timings();
    expect(timings.frames).toEqual([{ frame: 7, seconds: 79, redshiftSeconds: 56.2, extractSeconds: null, aovSeconds: null, beforeSeconds: 3, afterSeconds: 19.8 }]);
    expect(describeTimings(timings)).toBe(
      'timing (Redshift log Info): opening 10 s; 1 frame, 79 s per frame = Redshift 56.2 s + outside Redshift 22.8 s (Cinema 4D before Redshift 3 s, Cinema 4D after Redshift 19.8 s)',
    );
  });

  it('stdout in blocks (the tower): the frame goes by the Cinema 4D clock, and before/after are left out', () => {
    const timer = new FrameTimer(new Date(2026, 9, 13, 12, 0, 0).getTime(), 'Info');
    // Tudo chega junto, no mesmo instante, bem depois.
    const at = new Date(2026, 9, 13, 12, 5, 0).getTime();
    for (const line of [
      'Rendering frame 1 at <Tue Oct 13 12:00:25 2026>',
      'Redshift Info: Rendering frame 1...',
      'Redshift Info: Rendering time: 56.0s (2 device(s) used)',
      'Rendering frame 2 at <Tue Oct 13 12:01:44 2026>',
      'Redshift Info: Rendering frame 2...',
      'Redshift Info: Rendering time: 55.0s (2 device(s) used)',
      'Rendering successful: 160.4 sec.',
    ])
      timer.line(line, at);
    const timings = timer.timings();
    expect(timings.startupSeconds).toBe(25);
    expect(timings.frames).toEqual([
      { frame: 1, seconds: 79, redshiftSeconds: 56, extractSeconds: null, aovSeconds: null, beforeSeconds: null, afterSeconds: null },
      { frame: 2, seconds: 81.4, redshiftSeconds: 55, extractSeconds: null, aovSeconds: null, beforeSeconds: null, afterSeconds: null },
    ]);
  });

  it('no frame finished: no summary', () => {
    const timer = new FrameTimer(0, 'Info');
    timer.line('Loading Project: /x/scene.c4d', 1000);
    timer.line('Rendering frame 1 at <Tue Oct 13 12:00:00 2026>', 2000);
    expect(timer.timings().frames).toEqual([]);
    expect(describeTimings(timer.timings())).toBeNull();
  });
});
