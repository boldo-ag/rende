import { describe, expect, it, vi } from 'vitest';

import { authenticateMachine } from '@/lib/agent/auth';
import {
  ClaimRequest,
  ClaimResponse,
  CompleteRequest,
  FailRequest,
  FrameRequest,
  FrameResponse,
  HeartbeatRequest,
  HeartbeatResponse,
  HelloRequest,
  HelloResponse,
  isSafeRelativePath,
  MACHINE_TOKEN_PATTERN,
  ProbeResult,
  ReleaseRequest,
  ReleaseResponse,
  YieldRequest,
  YieldResponse,
} from '@/lib/agent/protocol';
import { agentTiming, DEFAULT_TIMING } from '@/lib/agent/timing';
import { bearerToken, hashMachineToken, isMachineTokenShape, mintMachineToken } from '@/lib/agent/token';
import type { Db } from '@/lib/db/types';
import { UnauthorizedError } from '@/lib/errors';

describe('the machine token', () => {
  it('is rende_m_ + 32 random bytes in base64url, never the same twice', () => {
    const a = mintMachineToken();
    const b = mintMachineToken();
    expect(a.token).toMatch(MACHINE_TOKEN_PATTERN);
    expect(a.token).not.toBe(b.token);
    expect(isMachineTokenShape(a.token)).toBe(true);
    expect(isMachineTokenShape('rende_m_short')).toBe(false);
    expect(isMachineTokenShape(`other_${a.token.slice(8)}`)).toBe(false);
  });

  it('is stored only as its SHA-256, with a short prefix for the screen', () => {
    const minted = mintMachineToken();
    expect(minted.hash).toBe(hashMachineToken(minted.token));
    expect(minted.hash).toMatch(/^[0-9a-f]{64}$/u);
    expect(minted.prefix).toBe(minted.token.slice(0, 12));
    expect(minted.hash).not.toContain(minted.token.slice(8));
  });

  it('is read from the Authorization header', () => {
    expect(bearerToken('Bearer rende_m_abc')).toBe('rende_m_abc');
    expect(bearerToken('bearer   rende_m_abc  ')).toBe('rende_m_abc');
    expect(bearerToken('Basic abc')).toBeNull();
    expect(bearerToken('Bearer')).toBeNull();
    expect(bearerToken(null)).toBeNull();
  });
});

// ─────────────────────────── authenticateMachine, contra um banco de mentira ───────────────────────────

const NOW = new Date('2026-10-12T15:00:00Z');

function fakeDb(row: { revokedAt?: Date | null; expiresAt?: Date | null } | null, token: string) {
  const stamped: unknown[] = [];
  const machineToken = {
    findUnique: async ({ where }: { where: { hash: string } }) =>
      row === null || where.hash !== hashMachineToken(token)
        ? null
        : { id: 't1', revokedAt: row.revokedAt ?? null, expiresAt: row.expiresAt ?? null, lastUsedAt: null, machine: { id: 'm1', name: 'TOWER-01' } },
    update: async (args: unknown) => {
      stamped.push(args);
      return {};
    },
  };
  return { db: { machineToken } as unknown as Db, stamped };
}

describe('authenticateMachine — the door of every agent route', () => {
  const { token } = mintMachineToken();

  it('turns a valid token into the machine actor and stamps lastUsedAt', async () => {
    const { db, stamped } = fakeDb({}, token);
    expect(await authenticateMachine(db, `Bearer ${token}`, NOW)).toEqual({ kind: 'machine', id: 'm1', name: 'TOWER-01' });
    expect(stamped).toHaveLength(1);
  });

  it.each([
    ['no header', null, {}],
    ['a session-like value', 'Bearer abc', {}],
    ['an unknown token', `Bearer ${mintMachineToken().token}`, {}],
    ['a revoked token', 'VALID', { revokedAt: new Date('2026-10-01T00:00:00Z') }],
    ['an expired token', 'VALID', { expiresAt: NOW }],
  ] as const)('refuses %s with 401', async (_label, header, row) => {
    const { db } = fakeDb(row, token);
    const value = header === 'VALID' ? `Bearer ${token}` : header;
    await expect(authenticateMachine(db, value, NOW)).rejects.toBeInstanceOf(UnauthorizedError);
  });
});

// ─────────────────────────────── os esquemas ───────────────────────────────

describe('the protocol schemas', () => {
  it('reads hello, with defaults', () => {
    const hello = HelloRequest.parse({ os: 'windows', hostname: 'TOWER-01', agentVersion: '0.1.0', gpuCount: 2 });
    // O agente de antes não manda `renderLanes` (0.8.0): uma pista.
    expect(hello).toEqual({ os: 'windows', hostname: 'TOWER-01', agentVersion: '0.1.0', c4dVersion: null, gpuCount: 2, gpuNames: [], renderLanes: 1 });
    expect(HelloRequest.parse({ os: 'linux', hostname: 'VM', agentVersion: '0.8.0', gpuCount: 4, renderLanes: 2 }).renderLanes).toBe(2);
    expect(HelloRequest.safeParse({ os: 'linux', hostname: 'VM', agentVersion: '0.8.0', gpuCount: 4, renderLanes: 0 }).success).toBe(false);
    expect(HelloRequest.safeParse({ os: 'linux', hostname: 'VM', agentVersion: '0.8.0', gpuCount: 4, renderLanes: 9 }).success).toBe(false);
    expect(HelloRequest.safeParse({ os: 'beos', hostname: 'x', agentVersion: '1', gpuCount: 1 }).success).toBe(false);
    expect(HelloRequest.safeParse({ os: 'linux', hostname: '', agentVersion: '1', gpuCount: 1 }).success).toBe(false);
  });

  it('reads the heartbeat and both of its answers', () => {
    expect(HeartbeatRequest.safeParse({ taskId: 't1', framesDone: 3 }).success).toBe(true);
    expect(HeartbeatRequest.safeParse({ taskId: 't1', framesDone: -1 }).success).toBe(false);
    // O servidor de antes não manda `yield`: não é pedido para ceder (marco 5).
    // Nem `update` (marco 8): ninguém pediu para atualizar o agente.
    expect(HeartbeatResponse.parse({ stop: false, leaseSeconds: 180 })).toEqual({ stop: false, leaseSeconds: 180, yield: false, update: false });
    expect(HeartbeatResponse.parse({ stop: false, leaseSeconds: 180, yield: true, update: true })).toEqual({ stop: false, leaseSeconds: 180, yield: true, update: true });
    expect(HeartbeatResponse.parse({ stop: true, reason: 'canceled' })).toEqual({ stop: true, reason: 'canceled' });
    expect(HeartbeatResponse.safeParse({ stop: true }).success).toBe(false);
  });

  it('reads the two sides of the claim: the old agent sends {}, and gets the render side', () => {
    expect(ClaimRequest.parse({})).toEqual({ slot: 'render', lane: 0, skipJobs: [], upscale: false });
    expect(ClaimRequest.parse({ slot: 'probe' })).toEqual({ slot: 'probe', lane: 0, skipJobs: [], upscale: false });
    expect(ClaimRequest.safeParse({ slot: 'gpu' }).success).toBe(false);
    // A pista (0.8.0): de 0 a 7; o agente de antes não manda, e é a 0.
    expect(ClaimRequest.parse({ slot: 'render', lane: 1 })).toEqual({ slot: 'render', lane: 1, skipJobs: [], upscale: false });
    // O upscale (0.16.0): só o agente que manda `upscale: true` recebe tarefa de upscale.
    expect(ClaimRequest.parse({ upscale: true }).upscale).toBe(true);
    // Os pulos (0.12.0): os jobs cuja cena não coube no disco, no máximo 50.
    expect(ClaimRequest.parse({ skipJobs: ['j1', ' j2 '] }).skipJobs).toEqual(['j1', 'j2']);
    expect(ClaimRequest.safeParse({ skipJobs: Array.from({ length: 51 }, (_, i) => `j${i}`) }).success).toBe(false);
    expect(ClaimRequest.safeParse({ skipJobs: [''] }).success).toBe(false);
    expect(ClaimRequest.safeParse({ lane: -1 }).success).toBe(false);
    expect(ClaimRequest.safeParse({ lane: 8 }).success).toBe(false);
    expect(ClaimRequest.safeParse({ lane: 1.5 }).success).toBe(false);
    // O servidor de antes não manda `probeSlot`: o agente não abre o lado de probe.
    const hello = { machine: { id: 'm1', name: 'TOWER-01', enabled: true }, heartbeatSeconds: 15, pollSeconds: 5, leaseSeconds: 180 };
    expect(HelloResponse.parse(hello).probeSlot).toBe(false);
    expect(HelloResponse.parse({ ...hello, probeSlot: true }).probeSlot).toBe(true);
    // O servidor de antes não manda `renderLanes` (0.8.0): o agente roda uma pista só.
    expect(HelloResponse.parse(hello).renderLanes).toBe(1);
    expect(HelloResponse.parse({ ...hello, renderLanes: 2 }).renderLanes).toBe(2);
  });

  it('reads yield: the frames done and only their files', () => {
    expect(YieldRequest.parse({ framesDone: 3, renderSeconds: 240 })).toEqual({ framesDone: 3, renderSeconds: 240, files: [] });
    expect(YieldRequest.safeParse({ framesDone: -1, renderSeconds: 1 }).success).toBe(false);
    expect(YieldRequest.safeParse({ framesDone: 1, renderSeconds: 1, files: [{ name: '/abs.png', bytes: 1, frame: 1 }] }).success).toBe(false);
    expect(YieldResponse.parse({ ok: true, kept: 3, requeued: 7 })).toEqual({ ok: true, kept: 3, requeued: 7 });
  });

  it('reads frames (0.7.0): one frame, its files already in the bucket (with the key), inside the job folder', () => {
    const files = [{ name: 'shot0001.png', bytes: 10, key: 'frames/job-1/shot0001.png' }];
    expect(FrameRequest.parse({ frame: 1, files })).toEqual({ frame: 1, files });
    expect(FrameRequest.safeParse({ frame: 1, files: [] }).success).toBe(false);
    expect(FrameRequest.safeParse({ frame: 1, files: [{ name: 'shot0001.png', bytes: 10 }] }).success).toBe(false);
    expect(FrameRequest.safeParse({ frame: 1.5, files }).success).toBe(false);
    expect(FrameRequest.safeParse({ frame: 1, files: [{ ...files[0], name: '../job-2/x.png' }] }).success).toBe(false);
    expect(FrameResponse.parse({ ok: true, framesSaved: 3 })).toEqual({ ok: true, framesSaved: 3 });
    // O servidor de antes não manda `liveFrames`: o agente sobe tudo no fim da tarefa, como antes.
    const hello = { machine: { id: 'm1', name: 'TOWER-01', enabled: true }, heartbeatSeconds: 15, pollSeconds: 5, leaseSeconds: 180, probeSlot: true };
    expect(HelloResponse.parse(hello).liveFrames).toBe(false);
    expect(HelloResponse.parse({ ...hello, liveFrames: true }).liveFrames).toBe(true);
  });

  it('keeps output files inside the job folder', () => {
    expect(isSafeRelativePath('frames/shot_0001.exr')).toBe(true);
    expect(isSafeRelativePath('frames\\shot_0001.exr')).toBe(true);
    for (const bad of ['', '/etc/passwd', '\\\\server\\share', 'C:/out/a.png', 'c:\\out', '../a.png', 'frames/../../a', 'a//b', './a', 'a\0b']) {
      expect(isSafeRelativePath(bad)).toBe(false);
    }
    const ok = CompleteRequest.parse({ framesDone: 1, renderSeconds: 12.5, files: [{ name: 'frames/a_0001.png', bytes: 10, frame: 1 }] });
    expect(ok.files[0]).toEqual({ name: 'frames/a_0001.png', bytes: 10, frame: 1, key: null });
    expect(CompleteRequest.parse({ framesDone: 0, renderSeconds: 0 }).files).toEqual([]);
    expect(CompleteRequest.safeParse({ framesDone: 1, renderSeconds: 1, files: [{ name: '../x.png', bytes: 1 }] }).success).toBe(false);
  });

  it('cuts nothing from fail, and defaults the rest', () => {
    expect(FailRequest.parse({ error: 'Redshift crashed' })).toEqual({ error: 'Redshift crashed', logTail: null, framesDone: 0 });
    expect(FailRequest.safeParse({ error: '   ' }).success).toBe(false);
    expect(FailRequest.safeParse({ error: 'x', logTail: 'y'.repeat(70_000) }).success).toBe(false);
  });

  it('reads release: an empty body (the agent stopping), the disk without room (0.12.0), and ok', () => {
    expect(ReleaseRequest.parse({})).toEqual({ reason: 'stopping' });
    expect(ReleaseRequest.parse({ reason: 'no-space', detail: 'needs 28.4 GB, 8.1 GB free' })).toEqual({ reason: 'no-space', detail: 'needs 28.4 GB, 8.1 GB free' });
    expect(ReleaseRequest.safeParse({ reason: 'tired' }).success).toBe(false);
    expect(ReleaseRequest.safeParse({ reason: 'no-space', detail: 'x'.repeat(201) }).success).toBe(false);
    expect(ReleaseResponse.parse({ ok: true })).toEqual({ ok: true });
    expect(ReleaseResponse.safeParse({ ok: false }).success).toBe(false);
  });

  it('keeps the whole probe JSON, checking only what the server reads', () => {
    const probe = ProbeResult.parse({
      ok: true,
      cena: 'C:\\cena.c4d',
      versaoC4D: 2026400,
      render: { largura: 1920, altura: 1080, frames: { modo: 'all', inicio: 120, fim: 360, passo: 1 }, motor: 1036219 },
      takes: { erro: 'AttributeError: no takes' },
      aovs: { lista: [] },
    });
    expect(probe['cena']).toBe('C:\\cena.c4d');
    expect(probe['aovs']).toEqual({ lista: [] });
    expect(ProbeResult.safeParse({ ok: false, erro: 'cena não encontrada' }).success).toBe(false);
    expect(ProbeResult.safeParse({ ok: true, render: { frames: { inicio: 1, fim: 10, passo: 0 } } }).success).toBe(false);
  });

  it('reads a claimed task, or none', () => {
    expect(ClaimResponse.parse({ task: null })).toEqual({ task: null, update: false });
    expect(ClaimResponse.parse({ task: null, update: true })).toEqual({ task: null, update: true });
    const task = {
      id: 't1',
      kind: 'RENDER',
      index: 1,
      attempt: 1,
      frames: { start: 1, end: 10, step: 1, count: 10 },
      job: { id: 'j1', number: 12, name: 'Teste', scene: { file: 'a.c4d', key: null, bytes: 100, hash: null }, take: null, c4dVersion: '2026.4' },
    };
    expect(ClaimResponse.parse({ task }).task?.frames?.count).toBe(10);
  });
});

describe('agentTiming — the lease can be shortened for a test, and only sanely', () => {
  it('is 15 s heartbeat, 5 s poll and 3 min lease by default', () => {
    expect(agentTiming({})).toEqual({ heartbeatSeconds: 15, pollSeconds: 5, leaseSeconds: 180 });
    expect(DEFAULT_TIMING.leaseSeconds).toBe(180);
  });

  it('takes RENDE_LEASE_SECONDS from 20 to 3600, and ignores anything else (with one warning)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(agentTiming({ RENDE_LEASE_SECONDS: '30' }).leaseSeconds).toBe(30);
    expect(agentTiming({ RENDE_LEASE_SECONDS: '5' }).leaseSeconds).toBe(180);
    expect(agentTiming({ RENDE_LEASE_SECONDS: 'soon' }).leaseSeconds).toBe(180);
    expect(agentTiming({ RENDE_LEASE_SECONDS: '' }).leaseSeconds).toBe(180);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
