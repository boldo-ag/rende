/**
 * OS CRITÉRIOS DOS ALERTAS (marco 12): o exemplo do time (Harbor segura as placas, Cedar entrega hoje e
 * espera), o filtro do Planner (lentidão com folga fica quieta; sem projeto vira INFO; sem Planner vale cru), e os
 * problemas da farm. Puro: uma foto da farm na mão.
 */
import { describe, expect, it } from 'vitest';

import { renderDeadlineOf, suggestPlannerProject } from '@/lib/planner/projects';
import { forecastQueue } from '@/lib/alerts/forecast';
import { evaluate, spanLabel, whenLabel, type SnapJob, type SnapProject, type Snapshot } from '@/lib/alerts/rules';

const at = (local: string): Date => new Date(`${local}-03:00`);
const NOW = at('2026-10-21T15:05:00');

function project(name: string, jobCode: string, phase: [string, string], delivery: [string, string]): SnapProject {
  const deadline = renderDeadlineOf({ currentPhase: { label: phase[0], endDate: phase[1] }, nextDelivery: { label: delivery[0], date: delivery[1] } });
  return { code: name.toLowerCase(), name, jobCode, deadline: deadline?.at ?? null, deadlineLabel: deadline?.label ?? null, deliveryLabel: delivery[0], deliveryDay: delivery[1], phaseLabel: phase[0], phaseEndDay: phase[1] };
}

const HARBOR = project('Harbor', 'JOB_HRB', ['Animated Renders R1', '2026-10-30'], ['Master 30s 16x9 - Family', '2026-10-23']);
const CEDAR = project('Cedar', 'JOB_CDR', ['Teaser Storyboards (animated) R2', '2026-10-21'], ['C4D Files + Toolkits', '2026-10-21']);
const COMET = project('Comet', 'JOB_CMT', ['Master 16x9 - Short Version', '2026-10-27'], ['Software Teaser Master 15s', '2026-11-17']);

function job(over: Partial<SnapJob> & Pick<SnapJob, 'id' | 'number' | 'name'>): SnapJob {
  return { priority: 50, submittedAt: at('2026-10-21T10:00:00'), framesLeft: 100, secPerFrame: 300, status: 'QUEUED', framesDone: 0, frameCount: 100, gpusNow: 0, ownSecPerFrame: null, spfFrom: { kind: 'job' }, project: null, ...over };
}

const harbor = job({ id: 'hrb', number: 47, name: 'Harbor_CENA05', status: 'RENDERING', gpusNow: 4, framesLeft: 220, framesDone: 180, frameCount: 400, secPerFrame: 366, ownSecPerFrame: 366, project: HARBOR });
const cedar = job({ id: 'cdr', number: 48, name: 'Cedar_SH020', submittedAt: at('2026-10-21T13:25:00'), framesLeft: 240, frameCount: 240, secPerFrame: 240, spfFrom: { kind: 'project', number: 41 }, project: CEDAR });

function snap(over: Partial<Snapshot> = {}): Snapshot {
  return {
    now: NOW,
    lanes: 4,
    jobs: [harbor, cedar],
    failing: [],
    machines: [],
    cloud: { vms: [], spentTodayCents: 0, offer: { product: 'gpu_8x_6000_ada', label: '8× RTX 6000 Ada', centsPerHour: 632 }, room: 3 },
    deliveryFailed: [],
    lastActivityAt: NOW,
    plannerOn: true,
    ...over,
  };
}

describe('the render deadline from Planner', () => {
  it('is the first of the phase end and the next delivery, at the end of that day in São Paulo, minus 4 h', () => {
    expect(CEDAR.deadline?.toISOString()).toBe(at('2026-10-21T20:00:00').toISOString());
    expect(HARBOR.deadline?.toISOString()).toBe(at('2026-10-23T20:00:00').toISOString());
    expect(HARBOR.deadlineLabel).toBe('Master 30s 16x9 - Family');
    expect(renderDeadlineOf({ currentPhase: null, nextDelivery: null })).toBeNull();
  });

  it('suggests the project by name, and stays quiet on a tie', () => {
    const projects = [
      { code: 'hrb', name: 'Harbor', jobCode: 'JOB_HRB' },
      { code: 'mdl', name: 'Meadow Lite', jobCode: 'JOB_MDL' },
      { code: 'mdg', name: 'Meadow Global', jobCode: 'JOB_MDG' },
      { code: 'lg50', name: 'Lagoon Wide', jobCode: 'JOB_LG50' },
      { code: 'lg200', name: 'Lagoon Tele', jobCode: 'JOB_LG200' },
    ];
    expect(suggestPlannerProject('Harbor_CENA05', projects)).toBe('hrb');
    expect(suggestPlannerProject('Meadow_Lite_SC01', projects)).toBe('mdl');
    expect(suggestPlannerProject('Meadow_SC01', projects)).toBeNull();
    expect(suggestPlannerProject('LG50_draft_v2', projects)).toBe('lg50');
    expect(suggestPlannerProject('SC07_Processador_SH020_WIDE', projects)).toBeNull();
  });
});

describe('the queue forecast', () => {
  it('fills the free GPUs in queue order', () => {
    const fc = forecastQueue([harbor, cedar], 4, NOW);
    expect(whenLabel(fc.get('hrb')?.endAt ?? NOW, NOW)).toBe('20:40');
    expect(whenLabel(fc.get('cdr')?.endAt ?? NOW, NOW)).toBe('tomorrow 00:40');
    expect(spanLabel(20_130_000)).toBe('5 h 36 min');
  });
});

describe('the alerts', () => {
  it('Cedar waits behind Harbor and delivers today: URGENT, with priority 76 recommended and the cloud as the other way', () => {
    const { findings } = evaluate(snap());
    expect(findings).toHaveLength(1);
    const alert = findings[0];
    expect(alert).toMatchObject({ key: 'deadline:job:cdr', level: 'URGENT', title: 'Cedar is waiting and delivers today' });
    expect(alert?.detail).toBe('#47 Harbor_CENA05 holds the 4 GPUs. Ends about tomorrow 00:40; the render is needed by 20:00.');
    const [priority, cloud, open] = alert?.data.suggestions ?? [];
    expect(priority).toMatchObject({ recommended: true, button: 'Set priority 76', action: { kind: 'priority', jobNumber: 48, priority: 76 } });
    expect(priority?.outcomes.map((item) => [item.text, item.tone])).toEqual([
      ['#48 ends about 19:05, before 20:00', 'good'],
      ['#47 ends about tomorrow 00:40, before Oct 23, 20:00', 'good'],
    ]);
    expect(cloud).toMatchObject({ recommended: false, action: { kind: 'cloud', product: 'gpu_8x_6000_ada', count: 1 }, title: 'Turn on 1 cloud machine, 8× RTX 6000 Ada' });
    expect(cloud?.outcomes[0]).toEqual({ text: '#48 ends about 18:44, before 20:00', tone: 'good' });
    expect(open?.action).toEqual({ kind: 'link', href: '/jobs/48' });
    expect(alert?.data.planner.map((fact) => [fact.project, fact.verdict?.text])).toEqual([
      ['Cedar', 'Late by about 4 h 41 min'],
      ['Harbor', '47 h 20 min of slack'],
    ]);
  });

  it('only a little slack is a WARNING', () => {
    const tight = job({ id: 'opr', number: 46, name: 'Opera_Online_R4', status: 'RENDERING', gpusNow: 4, framesLeft: 40, secPerFrame: 600, ownSecPerFrame: 600, project: project('Opera', 'JOB_OPR', ['Online R4', '2026-10-21'], ['Masters', '2026-10-23']) });
    const { findings } = evaluate(snap({ jobs: [tight] }));
    expect(findings.map((item) => [item.level, item.title])).toEqual([['WARNING', '#46 Opera_Online_R4 is tight on time']]);
  });

  it('a slow job with days of slack stays quiet (the footer says why); without a project it is INFO; without Planner it is a WARNING', () => {
    const comet = job({ id: 'cmt', number: 45, name: 'Comet_SC07', status: 'RENDERING', gpusNow: 2, framesLeft: 50, secPerFrame: 700, ownSecPerFrame: 700, project: COMET });
    const quiet = evaluate(snap({ jobs: [comet] }));
    expect(quiet.findings).toEqual([]);
    expect(quiet.quiet).toEqual([{ number: 45, name: 'Comet_SC07', reason: 'Master 16x9 - Short Version on Oct 27 · 6 days of slack' }]);

    const loose = { ...comet, project: null };
    expect(evaluate(snap({ jobs: [loose] })).findings.map((item) => [item.level, item.title])).toEqual([['INFO', 'Slow frames on #45 Comet_SC07']]);
    expect(evaluate(snap({ jobs: [loose], plannerOn: false })).findings.map((item) => [item.level, item.title])).toEqual([['WARNING', 'Slow frames on #45 Comet_SC07']]);
  });

  it('without Planner, Cedar is a job waiting for over an hour (WARNING), with the priority suggestion', () => {
    const { findings } = evaluate(snap({ plannerOn: false }));
    expect(findings.map((item) => [item.key, item.level, item.title])).toEqual([['stuck:job:cdr', 'WARNING', '#48 Cedar_SH020 has waited 1 h 40 min for a machine']]);
    expect(findings[0]?.data.suggestions[0]?.action).toEqual({ kind: 'priority', jobNumber: 48, priority: 76 });
  });

  it('a long queue: more than 5 waiting and a job with over 4 h ahead', () => {
    const waiting = [1, 2, 3, 4, 5, 6].map((n) => job({ id: `w${n}`, number: 60 + n, name: `Shot_${n}`, submittedAt: NOW }));
    const { findings } = evaluate(snap({ jobs: [harbor, ...waiting], plannerOn: false }));
    expect(findings.map((item) => [item.key, item.level, item.title])).toEqual([['queue', 'WARNING', 'The queue is long: 6 jobs waiting']]);
  });

  it('the farm problems: a frame failing twice, the farm stopped, a machine down, the cloud on for long, a failed Drive delivery', () => {
    const { findings } = evaluate(
      snap({
        jobs: [job({ id: 'z', number: 50, name: 'Comet_SC08', submittedAt: at('2026-10-21T14:30:00'), project: COMET })],
        lanes: 0,
        lastActivityAt: at('2026-10-21T14:40:00'),
        failing: [{ taskId: 't1', jobId: 'j44', jobNumber: 44, jobName: 'Comet_SC07', frame: 112, failures: 2, lastError: 'Redshift ran out of GPU memory.', machine: 'TOWER-02' }],
        machines: [{ id: 'm1', name: 'TOWER-01', downMinutes: 14, disk: null, hot: null, failures: null }],
        cloud: { vms: [{ id: 'v1', name: 'CLOUD-01', label: '8× RTX 6000 Ada', hoursOn: 9.2, centsPerHour: 632 }], spentTodayCents: 15_500, offer: null, room: 2 },
        deliveryFailed: [{ jobId: 'j40', number: 40, name: 'Shot', error: 'Drive refused the upload.' }],
      }),
    );
    expect(findings.map((item) => [item.key, item.level, item.title])).toEqual([
      ['fails:task:t1', 'FARM', 'Frame 112 of #44 failed twice'],
      ['farm:stopped', 'FARM', 'The farm is not taking jobs'],
      ['down:machine:m1', 'FARM', 'TOWER-01 went offline'],
      ['cloud:long:v1', 'WARNING', 'CLOUD-01 has been on for 9 h'],
      ['cloud:spend:2026-10-21', 'WARNING', 'Cloud spend today: US$ 155.00'],
      ['delivery:job:j40', 'FARM', '#40 could not be delivered to Drive'],
    ]);
  });
});
