import { describe, expect, it } from 'vitest';

import { canonicalOrigin, originAllowed } from '@/lib/auth/origin';
import {
  can,
  canManageJob,
  priorityCeiling,
  requireJobCreator,
  requireJobManager,
  requireMachineAdmin,
  requirePriorityAllowed,
} from '@/lib/auth/permissions';
import type { Actor } from '@/lib/ctx';
import { ForbiddenError, ValidationError } from '@/lib/errors';
import { machineStatus, MACHINE_STATUS_TONE } from '@/lib/machines/status';

const ADMIN: Actor = { kind: 'user', id: 'admin', email: 'admin@example.com', role: 'ADMIN' };
const ANA: Actor = { kind: 'user', id: 'ana', email: 'ana@example.com', role: 'ARTIST' };
const BIA: Actor = { kind: 'user', id: 'bia', email: 'bia@example.com', role: 'ARTIST' };
const MACHINE: Actor = { kind: 'machine', id: 'm1', name: 'TOWER-01' };
const WORKER: Actor = { kind: 'system', reason: 'test' };

const anasJob = { ownerId: 'ana' };

describe('who can do what', () => {
  it('lets everyone see jobs and machines, and send jobs', () => {
    for (const role of ['ADMIN', 'ARTIST'] as const) {
      expect(can(role, 'job:read')).toBe(true);
      expect(can(role, 'job:create')).toBe(true);
      expect(can(role, 'machine:read')).toBe(true);
    }
  });

  it('lets only the owner or an admin change a job', () => {
    expect(canManageJob({ id: 'ana', role: 'ARTIST' }, anasJob)).toBe(true);
    expect(canManageJob({ id: 'bia', role: 'ARTIST' }, anasJob)).toBe(false);
    expect(canManageJob({ id: 'admin', role: 'ADMIN' }, anasJob)).toBe(true);
    expect(() => requireJobManager(ANA, anasJob)).not.toThrow();
    expect(() => requireJobManager(ADMIN, anasJob)).not.toThrow();
    expect(() => requireJobManager(BIA, anasJob)).toThrow('Only the owner of this job or an admin can change it.');
  });

  it('keeps machines for admins', () => {
    expect(can('ADMIN', 'machine:manage')).toBe(true);
    expect(can('ARTIST', 'machine:manage')).toBe(false);
    expect(() => requireMachineAdmin(ADMIN)).not.toThrow();
    expect(() => requireMachineAdmin(ANA)).toThrow(ForbiddenError);
  });

  it('never lets a machine token act as a person; the worker passes', () => {
    expect(() => requireJobManager(MACHINE, anasJob)).toThrow('A machine token cannot do this.');
    expect(() => requireJobCreator(MACHINE)).toThrow(ForbiddenError);
    expect(() => requireMachineAdmin(MACHINE)).toThrow(ForbiddenError);
    expect(() => requireJobManager(WORKER, anasJob)).not.toThrow();
    expect(() => requireMachineAdmin(WORKER)).not.toThrow();
  });
});

describe('the priority range', () => {
  it('goes to 75 for artists and to 100 for admins', () => {
    expect(priorityCeiling('ARTIST')).toBe(75);
    expect(priorityCeiling('ADMIN')).toBe(100);
    expect(() => requirePriorityAllowed(ANA, 75)).not.toThrow();
    expect(() => requirePriorityAllowed(ANA, 0)).not.toThrow();
    expect(() => requirePriorityAllowed(ADMIN, 100)).not.toThrow();
  });

  it('keeps 76 to 100 (the urgent range) for admins, with a 403 that names the ceiling', () => {
    try {
      requirePriorityAllowed(ANA, 76);
      throw new Error('expected a throw');
    } catch (error) {
      expect(error).toBeInstanceOf(ForbiddenError);
      expect((error as ForbiddenError).message).toContain('up to 75');
      expect((error as ForbiddenError).details).toEqual({ ceiling: 75 });
    }
  });

  it('refuses a priority outside 0 to 100 as bad input (422), for anyone', () => {
    expect(() => requirePriorityAllowed(ADMIN, 101)).toThrow(ValidationError);
    expect(() => requirePriorityAllowed(ADMIN, -1)).toThrow(ValidationError);
    expect(() => requirePriorityAllowed(WORKER, 50.5)).toThrow('Priority goes from 0 to 100.');
  });
});

describe('the origin check of panel writes', () => {
  it('reads the app origin from AUTH_URL', () => {
    expect(canonicalOrigin('https://render.example.com')).toBe('https://render.example.com');
    expect(canonicalOrigin('http://localhost:3005/')).toBe('http://localhost:3005');
    expect(canonicalOrigin(undefined)).toBeNull();
    expect(canonicalOrigin('not a url')).toBeNull();
  });

  it('lets through requests without Origin (curl, the agent) and the app itself', () => {
    expect(originAllowed(null, 'https://render.example.com')).toBe(true);
    expect(originAllowed('https://render.example.com', 'https://render.example.com')).toBe(true);
  });

  it('stops a sibling app on the same site, and any other origin', () => {
    expect(originAllowed('https://other.example.com', 'https://render.example.com')).toBe(false);
    expect(originAllowed('http://render.example.com', 'https://render.example.com')).toBe(false);
    expect(originAllowed('https://evil.example', undefined)).toBe(false);
  });
});

describe('machineStatus — derived, never stored', () => {
  const NOW = new Date('2026-10-12T15:00:00Z');
  const secondsAgo = (s: number): Date => new Date(NOW.getTime() - s * 1000);

  it('says Disabled first, whatever else is true', () => {
    expect(machineStatus({ enabled: false, lastSeenAt: secondsAgo(1) }, true, NOW, 180)).toBe('DISABLED');
  });

  it('says Offline after the lease without a signal, or before the first one', () => {
    expect(machineStatus({ enabled: true, lastSeenAt: secondsAgo(181) }, true, NOW, 180)).toBe('OFFLINE');
    expect(machineStatus({ enabled: true, lastSeenAt: secondsAgo(180) }, false, NOW, 180)).toBe('IDLE');
    expect(machineStatus({ enabled: true, lastSeenAt: null }, false, NOW, 180)).toBe('OFFLINE');
  });

  it('says Rendering when it holds a task, Idle when not', () => {
    expect(machineStatus({ enabled: true, lastSeenAt: secondsAgo(10) }, true, NOW, 180)).toBe('RENDERING');
    expect(machineStatus({ enabled: true, lastSeenAt: secondsAgo(10) }, false, NOW, 180)).toBe('IDLE');
  });

  it('paints a missing machine orange and a rendering one purple', () => {
    expect(MACHINE_STATUS_TONE.OFFLINE).toBe('caution');
    expect(MACHINE_STATUS_TONE.RENDERING).toBe('brand');
  });
});
