/**
 * O MARCO 7 SEM BANCO: os meses de São Paulo, as horas com as pistas juntas, quem escolhe para quem é
 * o job, quem mexe em qual switch e a pasta do Drive dos jobs pessoais. O banco de verdade está em
 * `tests/db/locadores.test.ts`.
 */
import { describe, expect, it } from 'vitest';

import { canSeeJob, canSeeMachine, canSwitchMachine } from '@/lib/auth/permissions';
import { deliveryPath } from '@/lib/delivery/naming';
import { resolveBilling } from '@/lib/jobs/billing';
import { laneGpus } from '@/lib/jobs/queue';
import { monthKeyOf, monthLabel, monthRange, shiftMonth, unionHours } from '@/lib/reports/machines';

describe('months in São Paulo', () => {
  it('start and end at midnight in São Paulo (03:00 UTC)', () => {
    const range = monthRange('2026-10');
    expect(range.start.toISOString()).toBe('2026-10-01T03:00:00.000Z');
    expect(range.end.toISOString()).toBe('2026-11-01T03:00:00.000Z');
    expect(monthRange('2026-12').end.toISOString()).toBe('2027-01-01T03:00:00.000Z');
  });

  it('the month of an instant, the months around, the label', () => {
    expect(monthKeyOf(new Date('2026-11-01T02:59:00Z'))).toBe('2026-10');
    expect(monthKeyOf(new Date('2026-11-01T03:00:00Z'))).toBe('2026-11');
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(monthLabel('2026-10')).toBe('October 2026');
    expect(() => monthRange('2026-13')).toThrow();
  });
});

describe('hours', () => {
  const h = (hours: number): number => hours * 3_600_000;
  it('two lanes at the same time count one hour on the clock', () => {
    expect(unionHours([[0, h(1)], [0, h(1)]])).toBe(1);
    expect(unionHours([[0, h(1)], [h(0.5), h(2)], [h(3), h(4)]])).toBe(3);
    expect(unionHours([])).toBe(0);
  });

  it('the GPUs of a lane: the machine\'s GPUs split by its lanes, at least 1', () => {
    expect(laneGpus({ gpuCount: 4, renderLanes: 2 })).toBe(2);
    expect(laneGpus({ gpuCount: 2, renderLanes: 2 })).toBe(1);
    expect(laneGpus({ gpuCount: null, renderLanes: 1 })).toBe(1);
  });
});

describe('who a job is for', () => {
  it('without machines: Acme; outside lessor: personal; with machines: they choose', () => {
    expect(resolveBilling('company', null, true)).toBe('COMPANY');
    expect(() => resolveBilling('company', 'PERSONAL', true)).toThrow('Personal jobs are for people who rent machines to Acme.');
    expect(resolveBilling('personal', null, true)).toBe('PERSONAL');
    expect(() => resolveBilling('personal', 'COMPANY', true)).toThrow();
    expect(() => resolveBilling('choose', null, true)).toThrow('Choose who this job is for');
    expect(resolveBilling('choose', null, false)).toBe('COMPANY');
    expect(resolveBilling('choose', 'PERSONAL', true)).toBe('PERSONAL');
  });

  it('a personal job goes to the Pessoal folder in Drive', () => {
    expect(deliveryPath('luiz.reis@example.com', 'CENA04', 12, true)).toBe('Renders/luiz.reis/Pessoal/CENA04_12/CENA04_12_renders.zip');
  });
});

describe('who sees and switches', () => {
  const admin = { id: 'a', role: 'ADMIN' as const };
  const artist = { id: 'b', role: 'ARTIST' as const };
  const lessor = { id: 'l', role: 'LESSOR' as const };
  const rented = { ownerId: 'l' };
  const company = { ownerId: null };

  it('jobs and machines', () => {
    expect(canSeeJob(artist, { ownerId: 'l', billing: 'PERSONAL' })).toBe(false);
    expect(canSeeJob(artist, { ownerId: 'l', billing: 'COMPANY' })).toBe(true);
    expect(canSeeJob(lessor, { ownerId: 'b', billing: 'COMPANY' })).toBe(false);
    expect(canSeeJob(admin, { ownerId: 'l', billing: 'PERSONAL' })).toBe(true);
    expect(canSeeMachine(lessor, company)).toBe(false);
    expect(canSeeMachine(lessor, rented)).toBe(true);
  });

  it('switches', () => {
    expect(canSwitchMachine(lessor, rented, 'companyAvailable', true)).toBe(true);
    expect(canSwitchMachine(admin, rented, 'companyAvailable', false)).toBe(true);
    expect(canSwitchMachine(admin, rented, 'companyAvailable', true)).toBe(false);
    expect(canSwitchMachine(admin, company, 'companyAvailable', false)).toBe(false);
    expect(canSwitchMachine(artist, rented, 'takesJobs', false)).toBe(false);
    expect(canSwitchMachine(admin, company, 'takesJobs', true)).toBe(true);
  });
});
