/**
 * O RENDE DE OUTRA EMPRESA (22/12/2026, etapa 8a de notas internas): o que o ambiente liga e desliga, o fuso
 * (com horário de verão).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { companyLabel, companyName, farmLine, farmOf } from '@/lib/farm';
import { billingChoiceFor } from '@/lib/jobs/billing';
import type { Ctx } from '@/lib/ctx';
import { localDate, localMidnight, startOfToday, timeZoneFrom } from '@/lib/timezone';

afterEach(() => vi.unstubAllEnvs());

describe('what a farm has', () => {
  it('an empty .env has no company, no rentals and no Drive; the one of Acme has it all', () => {
    const none = farmOf({});
    expect(none).toEqual({ company: null, rentals: false, upscale: false, drive: false, desktop: false });
    expect([farmLine(none), companyName(none), companyLabel(none)]).toEqual(['Rende is a render farm.', 'the company', 'Company']);
    const company = farmOf({ RENDE_COMPANY: ' Acme ', RENDE_RENTALS: 'ON', RENDE_UPSCALE: 'on', DRIVE_ROOT_FOLDER_ID: 'x', RENDE_RELEASES_LOCAL_DIR: '/srv/releases', CONTA_ISSUER: 'https://conta.example' });
    // O `compose.caddy.yml` põe a pasta do app desktop em todo servidor; sem a Conta, o app não entra (etapa 8c).
    expect(farmOf({ RENDE_RELEASES_LOCAL_DIR: '/srv/releases' }).desktop).toBe(false);
    expect(company).toEqual({ company: 'Acme', rentals: true, upscale: true, drive: true, desktop: true });
    expect(farmLine(company)).toBe('Rende is the Acme render farm.');
  });

  it('without rentals, every job is for the company, even from someone who owns a machine', async () => {
    const ctx = { db: { machine: { count: () => Promise.resolve(2) } } } as unknown as Ctx;
    const owner = { id: 'u', role: 'ARTIST' as const };
    expect(await billingChoiceFor(ctx, owner)).toBe('choose');
    vi.stubEnv('RENDE_RENTALS', '');
    expect(await billingChoiceFor(ctx, owner)).toBe('company');
  });
});

describe('the time zone of the farm', () => {
  it('comes from RENDE_TIMEZONE; a wrong name does not stop the server', () => {
    expect(timeZoneFrom({ RENDE_TIMEZONE: 'Asia/Tokyo' })).toBe('Asia/Tokyo');
    expect(timeZoneFrom({ RENDE_TIMEZONE: 'Mars/Olympus' })).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });

  it('finds midnight on both sides of daylight saving, and across the date line', () => {
    expect(localMidnight(2026, 7, 1, 'America/New_York').toISOString()).toBe('2026-07-01T04:00:00.000Z');
    expect(localMidnight(2026, 1, 1, 'America/New_York').toISOString()).toBe('2026-01-01T05:00:00.000Z');
    // O dia em que o relógio anda (8 de março): a meia-noite ainda é a do inverno, e a do dia seguinte, a do verão.
    expect(localMidnight(2026, 3, 8, 'America/New_York').toISOString()).toBe('2026-03-08T05:00:00.000Z');
    expect(localMidnight(2026, 3, 9, 'America/New_York').toISOString()).toBe('2026-03-09T04:00:00.000Z');
    expect(localMidnight(2026, 13, 1, 'UTC').toISOString()).toBe('2027-01-01T00:00:00.000Z');
    expect(startOfToday(new Date('2026-10-16T20:00:00Z'), 'Asia/Tokyo').toISOString()).toBe('2026-10-16T15:00:00.000Z');
    expect(localDate(new Date('2026-10-16T20:00:00Z'), 'Asia/Tokyo')).toEqual({ year: 2026, month: 10, day: 17 });
  });
});
