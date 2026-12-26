/**
 * QUEM CEDE (marco 5, `src/lib/jobs/preempt.ts`): a escolha pura, sem banco. O banco de verdade
 * (o pedido gravado, o sinal de vida, o corte da tarefa) está em `tests/db/urgencia.test.ts`.
 */
import { describe, expect, it } from 'vitest';

import { freeLanes, freeSeenSeconds, planYields, type FreeLane, type RunningRender, type UrgentJob } from '@/lib/jobs/preempt';

const urgent = (over: Partial<UrgentJob> = {}): UrgentJob => ({ id: 'U', number: 9, priority: 90, requiresOs: null, billing: 'COMPANY', ownerId: 'admin', waiting: 2, yielding: 0, ...over });

/** Uma pista livre de máquina da empresa, no sistema dado. */
const lane = (id: string, os: string, over: Partial<FreeLane> = {}): FreeLane => ({ id, os, ownerId: null, companyAvailable: true, ...over });

const at = (seconds: number): Date => new Date(Date.UTC(2026, 9, 13, 12, 0, seconds));

const running = (taskId: string, over: Partial<RunningRender> = {}): RunningRender => ({
  taskId,
  jobPriority: 50,
  machineOs: 'linux',
  machineEnabled: true,
  machineOwnerId: null,
  machineCompany: true,
  startedAt: at(0),
  yielding: false,
  ...over,
});

const ids = (picks: ReturnType<typeof planYields>): string[] => picks.map((pick) => pick.taskId);

describe('planYields — who makes room for an urgent job', () => {
  it('asks one machine for each waiting task when no machine is free', () => {
    const picks = planYields([urgent({ waiting: 2 })], [running('a'), running('b'), running('c')], []);
    expect(picks).toHaveLength(2);
    expect(picks.every((pick) => pick.forJobId === 'U' && pick.forJobNumber === 9)).toBe(true);
  });

  it('takes the lowest priority first, and on a tie the task that started last', () => {
    const tasks = [running('old-50', { startedAt: at(0) }), running('new-50', { startedAt: at(30) }), running('low-20', { jobPriority: 20, startedAt: at(0) })];
    expect(ids(planYields([urgent({ waiting: 1 })], tasks, []))).toEqual(['low-20']);
    expect(ids(planYields([urgent({ waiting: 2 })], tasks, []))).toEqual(['low-20', 'new-50']);
    expect(ids(planYields([urgent({ waiting: 3 })], tasks, []))).toEqual(['low-20', 'new-50', 'old-50']);
  });

  it('never asks a task of a job as urgent as (or more than) the urgent one', () => {
    expect(planYields([urgent({ priority: 80 })], [running('same', { jobPriority: 80 }), running('more', { jobPriority: 95 })], [])).toEqual([]);
    expect(ids(planYields([urgent({ priority: 90 })], [running('less-urgent', { jobPriority: 80 })], []))).toEqual(['less-urgent']);
  });

  it('counts the tasks already making room for it, and never asks them twice', () => {
    const tasks = [running('a', { yielding: true }), running('b'), running('c')];
    expect(ids(planYields([urgent({ waiting: 2, yielding: 1 })], tasks, []))).toHaveLength(1);
    expect(planYields([urgent({ waiting: 2, yielding: 2 })], tasks, [])).toEqual([]);
    expect(ids(planYields([urgent({ waiting: 3, yielding: 1 })], tasks, []))).not.toContain('a');
  });

  it('lets a free machine that serves the job take a waiting task by itself', () => {
    const free: FreeLane[] = [lane('idle', 'linux')];
    expect(ids(planYields([urgent({ waiting: 1 })], [running('a')], free))).toEqual([]);
    expect(ids(planYields([urgent({ waiting: 2 })], [running('a'), running('b')], free))).toHaveLength(1);
  });

  it('matches the system the job asks for: on the free machines and on the ones that make room', () => {
    const job = urgent({ waiting: 1, requiresOs: 'windows' });
    // A máquina livre é Linux: não serve, e não conta.
    const tasks = [running('linux-box'), running('windows-box', { machineOs: 'windows', jobPriority: 60 })];
    expect(ids(planYields([job], tasks, [lane('idle-linux', 'linux')]))).toEqual(['windows-box']);
    expect(ids(planYields([job], tasks, [lane('idle-windows', 'windows')]))).toEqual([]);
  });

  it('skips a disabled machine: it would not take the urgent job after making room', () => {
    expect(ids(planYields([urgent({ waiting: 1 })], [running('off', { machineEnabled: false, jobPriority: 10 }), running('on')], []))).toEqual(['on']);
  });

  it('serves several urgent jobs in queue order, a task and a free machine counting for one job only', () => {
    const first = urgent({ id: 'U1', number: 1, priority: 95, waiting: 1 });
    const second = urgent({ id: 'U2', number: 2, priority: 85, waiting: 2 });
    const tasks = [running('a', { jobPriority: 40 }), running('b', { jobPriority: 50 }), running('c', { jobPriority: 90 })];
    const picks = planYields([first, second], tasks, [lane('idle', 'linux')]);
    // O U1 fica com a máquina livre; o U2 tem duas esperando e nenhuma livre: as duas de menor prioridade.
    // A de prioridade 90 não cede para o U2 (85).
    expect(picks.map((pick) => [pick.taskId, pick.forJobId])).toEqual([
      ['a', 'U2'],
      ['b', 'U2'],
    ]);
  });

  it('calls a machine free while it was seen in the last two heartbeats', () => {
    expect(freeSeenSeconds()).toBe(30);
  });

  it('counts free LANES (0.8.0): a two-lane machine with one render has one free lane, and it takes an urgent task by itself', () => {
    expect(freeLanes({ id: 'vm', os: 'linux', ownerId: null, companyAvailable: true, renderLanes: 2, renders: 0 })).toEqual([
      lane('vm', 'linux'),
      lane('vm', 'linux'),
    ]);
    expect(freeLanes({ id: 'vm', os: 'linux', ownerId: null, companyAvailable: true, renderLanes: 2, renders: 1 })).toEqual([lane('vm', 'linux')]);
    expect(freeLanes({ id: 'vm', os: 'linux', ownerId: null, companyAvailable: true, renderLanes: 2, renders: 2 })).toEqual([]);
    // A máquina que voltou com menos pistas e ainda segura renders a mais: nenhuma livre, nunca negativo.
    expect(freeLanes({ id: 'vm', os: 'linux', ownerId: null, companyAvailable: true, renderLanes: 1, renders: 2 })).toEqual([]);
    const free = freeLanes({ id: 'vm', os: 'linux', ownerId: null, companyAvailable: true, renderLanes: 2, renders: 1 });
    // Uma esperando: a pista livre pega. Duas: a pista livre pega uma, e o render da outra pista cede.
    expect(planYields([urgent({ waiting: 1 })], [running('lane0')], free)).toEqual([]);
    expect(planYields([urgent({ waiting: 2 })], [running('lane0')], free).map((pick) => pick.taskId)).toEqual(['lane0']);
  });

  it('marco 7: a company job only uses machines with "Acme available"; a personal job only its owner\'s', () => {
    const luizCompanyOff = running('luiz-personal', { machineOwnerId: 'luiz', machineCompany: false, jobPriority: 10 });
    const luizCompanyOn = running('luiz-company', { machineOwnerId: 'luiz', machineCompany: true, jobPriority: 20 });
    // O urgente da empresa não tira da máquina que desligou o "Acme available", mesmo com prioridade menor.
    expect(ids(planYields([urgent({ waiting: 1 })], [luizCompanyOff, luizCompanyOn], []))).toEqual(['luiz-company']);
    // A pista livre do Luiz sem "Acme available" não conta para o urgente da empresa.
    expect(ids(planYields([urgent({ waiting: 1 })], [running('tower')], [lane('luiz', 'linux', { ownerId: 'luiz', companyAvailable: false })]))).toEqual(['tower']);
    // O urgente pessoal do Luiz só olha as máquinas dele.
    const personal = urgent({ billing: 'PERSONAL', ownerId: 'luiz', waiting: 1 });
    expect(ids(planYields([personal], [running('tower', { jobPriority: 10 }), luizCompanyOff], []))).toEqual(['luiz-personal']);
    expect(planYields([personal], [running('tower')], [lane('luiz', 'linux', { ownerId: 'luiz', companyAvailable: false })])).toEqual([]);
  });
});
