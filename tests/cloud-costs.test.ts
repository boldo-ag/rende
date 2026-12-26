/**
 * O CUSTO DA NUVEM (10/11/2026, `src/lib/reports/cloud.ts`): a velocidade de cada placa no mesmo job, o
 * gasto cortado no mês e por dia de São Paulo, quanto do tempo pago virou render, o veredito de cada tipo e
 * a comparação com a torre alugada.
 */
import { describe, expect, it } from 'vitest';

import { cloudCsv, gpuModel, speedIndex, summarizeCloud, type CloudFrameInput, type CloudVmInput, type SpeedSample } from '@/lib/reports/cloud';
import { dailyChart } from '@/lib/reports/cloud-view';
import { monthRange } from '@/lib/reports/machines';

const OCT = monthRange('2026-10');
const NOW = new Date('2026-11-10T12:00:00Z');
const H = 3_600_000;

function vm(id: string, label: string, provider: string, cents: number, start: string, hours: number, ready: boolean, on = false): CloudVmInput {
  const createdAt = new Date(start);
  return {
    id,
    machineId: `m-${id}`,
    machineName: `TOWER-${id}`,
    provider,
    label,
    gpuCount: Number(label.split('×')[0]),
    gpusPerLane: 1,
    centsPerHour: cents,
    createdAt,
    readyAt: ready ? new Date(createdAt.getTime() + 6 * 60_000) : null,
    terminatedAt: on ? null : new Date(createdAt.getTime() + hours * H),
    on,
  };
}

function frames(machine: CloudVmInput, count: number, seconds: number, job = 100): CloudFrameInput[] {
  const from = machine.createdAt.getTime() + 10 * 60_000;
  return Array.from({ length: count }, (_, index) => ({ machineId: machine.machineId, jobNumber: job, seconds, finishedAt: new Date(from + index * 1000) }));
}

const SPEEDS = new Map([
  ['RTX 6000 Ada', { speed: 1, jobs: 50 }],
  ['L40S', { speed: 0.9, jobs: 10 }],
  ['RTX 4090', { speed: 0.95, jobs: 40 }],
]);

describe('the GPU name', () => {
  it('drops the count, the brand and "Generation"', () => {
    expect(['4× RTX 6000 Ada', 'NVIDIA GeForce RTX 4090', 'NVIDIA RTX 6000 Ada Generation', '8× L40S'].map(gpuModel)).toEqual(['RTX 6000 Ada', 'RTX 4090', 'RTX 6000 Ada', 'L40S']);
  });
});

describe('the speed per GPU', () => {
  it('compares each GPU to the RTX 6000 Ada on the same jobs, and needs 3 jobs with 5 frames each', () => {
    const sample = (jobId: string, model: string, count: number, avg: number): SpeedSample => ({ jobId, model, frames: count, seconds: count * avg });
    const speeds = speedIndex([
      sample('j1', 'RTX 6000 Ada', 10, 100),
      sample('j1', 'L40S', 10, 110),
      sample('j2', 'RTX 6000 Ada', 10, 100),
      sample('j2', 'L40S', 10, 120),
      sample('j3', 'RTX 6000 Ada', 6, 200),
      sample('j3', 'L40S', 6, 220),
      sample('j3', 'RTX 5090', 6, 100),
      sample('j1', 'RTX 5090', 6, 50),
      // Poucos frames: não conta.
      sample('j2', 'RTX 5090', 4, 10),
    ]);
    expect(speeds.get('RTX 6000 Ada')).toEqual({ speed: 1, jobs: 3 });
    expect(speeds.get('L40S')).toEqual({ speed: 0.88, jobs: 3 });
    expect(speeds.get('RTX 5090')).toEqual({ speed: null, jobs: 2 });
  });
});

describe('the month in the cloud', () => {
  const ada = vm('A', '4× RTX 6000 Ada', 'massed', 316, '2026-10-20T12:00:00Z', 10, true);
  // Liga às 23h do dia 20 em São Paulo e desliga à 1h do dia 21.
  const l40s = vm('B', '4× L40S', 'massed', 388, '2026-10-21T02:00:00Z', 2, true);
  const broken = vm('C', '8× RTX 5090', 'shadeform', 560, '2026-10-22T10:00:00Z', 0.5, false);
  const summary = summarizeCloud({
    range: OCT,
    now: NOW,
    vms: [ada, l40s, broken],
    // 30 h de placa na 6000 Ada (75% das 40 pagas) e 4 h na L40S (50% das 8).
    frames: [...frames(ada, 400, 270, 101), ...frames(l40s, 40, 360, 102)],
    speeds: SPEEDS,
    towerRateBrl: 1.5,
    towerFromLessor: false,
  });

  it('adds what each VM cost, what was paid idle, and the VM that never rendered', () => {
    expect(summary.totals).toMatchObject({ costUsd: 42.16, vms: 3, hours: 12.5, frames: 440, renderGpuHours: 34, use: 0.654, idleUsd: 14.58, neverRenderedVms: 1, neverRenderedUsd: 2.8 });
    expect(summary.vms.map((row) => [row.name, Math.round(row.use * 100), row.jobs])).toEqual([
      ['TOWER-A', 75, [101]],
      ['TOWER-B', 50, [102]],
      ['TOWER-C', 0, []],
    ]);
    expect(summary.vms.map((row) => row.setupMinutes)).toEqual([6, 6, null]);
  });

  it('splits the money by São Paulo day, and shows every day up to today', () => {
    const day = (key: string) => summary.daily.find((row) => row.day === key)?.costUsd;
    expect([day('2026-10-19'), day('2026-10-20'), day('2026-10-21'), day('2026-10-22')]).toEqual([0, 35.48, 3.88, 2.8]);
    expect(summary.daily).toHaveLength(31);
  });

  it('ranks the machine types by the real cost of a GPU-hour, adjusted to the speed', () => {
    expect(summary.types.map((row) => [row.label, row.realCostUsd === null ? null : Math.round(row.realCostUsd * 100) / 100, row.verdict])).toEqual([
      ['4× RTX 6000 Ada', 1.05, 'best'],
      ['4× L40S', 2.16, 'expensive'],
      ['8× RTX 5090', null, 'never'],
    ]);
  });

  it('compares with the rented tower', () => {
    expect(summary.tower).toEqual({ rateBrl: 1.5, fromLessor: false, rateUsd: 0.283, speed: 0.95, realCostUsd: 0.298 });
    expect(summary.compare.towerMonthBrl).toBe(2160);
    expect(summary.compare.towers).toBe(0.1);
    // 30 + 4 × 0,9 = 33,6 h de 6000 Ada, ÷ 0,95 na torre, × R$ 1,5000.
    expect(summary.compare.sameWorkBrl).toBe(53.05);
    expect(summary.compare.breakEvenGpuHours).toBe(325);
  });

  it('counts only the part of a VM inside the month, and a VM on now until now', () => {
    const across = vm('D', '4× RTX 6000 Ada', 'massed', 316, '2026-10-31T23:00:00Z', 10, true);
    const running = vm('E', '4× RTX 6000 Ada', 'massed', 316, '2026-11-10T10:00:00Z', 0, true, true);
    const oct = summarizeCloud({ range: OCT, now: NOW, vms: [across], frames: [], speeds: SPEEDS, towerRateBrl: 1.5, towerFromLessor: false });
    const nov = summarizeCloud({ range: monthRange('2026-11'), now: NOW, vms: [across, running], frames: [], speeds: SPEEDS, towerRateBrl: 1.5, towerFromLessor: false });
    // Até 03:00 UTC do dia 1 (meia-noite em São Paulo): 4 h em outubro, 6 h em novembro.
    expect(oct.totals.costUsd).toBe(12.64);
    expect(nov.totals.costUsd).toBe(18.96 + 6.32);
    expect(nov.running.map((row) => row.name)).toEqual(['TOWER-E']);
    expect(nov.totals.neverRenderedVms).toBe(1);
  });

  it('writes one CSV line per VM', () => {
    const csv = cloudCsv({ ...summary, month: OCT, label: 'October 2026', previous: '2026-09', next: '2026-11', provider: 'all', brlPerUsd: 5.3 });
    const lines = csv.trim().split('\r\n');
    expect(lines).toHaveLength(4);
    expect(lines[1]).toBe('2026-10;TOWER-A;4× RTX 6000 Ada;Massed;2026-10-20 12:00;3,16;10,00;6;400;30,00;75;31,60;167,48;#101');
  });
});

describe('the chart per day', () => {
  it('has a round axis and marks the peak', () => {
    const chart = dailyChart([
      { day: '2026-10-22', costUsd: 62 },
      { day: '2026-10-23', costUsd: 196 },
      { day: '2026-10-24', costUsd: 0 },
    ]);
    expect(chart.ticks.map((tick) => tick.value)).toEqual([0, 50, 100, 150, 200]);
    expect(chart.points.map((point) => [point.label, point.value, point.peak])).toEqual([
      [22, '62', false],
      [23, 'US$ 196', true],
      [24, '', false],
    ]);
    expect(chart.summary).toBe('Cloud spend per day. Peak of US$ 196.00 on day 23.');
  });
});
