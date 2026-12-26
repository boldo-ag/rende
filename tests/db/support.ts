/**
 * As peças dos testes de banco: o cliente do `rende_test`, a limpeza entre casos e os atalhos para
 * montar gente, máquina, job e os `Ctx` de cada um (com o relógio na mão do teste).
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, type Role } from '@prisma/client';
import { inject } from 'vitest';

import type { AgentCtx } from '@/lib/agent/context';
import { DEFAULT_TIMING, type AgentTiming } from '@/lib/agent/timing';
import type { Ctx } from '@/lib/ctx';
import { createJob, type CreateJobInput } from '@/lib/jobs/commands';

export type UserActor = { kind: 'user'; id: string; email: string; role: Role };

export function openDb(): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: inject('databaseUrl') }) });
}

/** Tudo vazio, e o `#1` de volta ao começo. */
export async function resetDb(db: PrismaClient): Promise<void> {
  await db.$executeRawUnsafe('TRUNCATE "FarmSettings", "AccessLink", "PasswordCredential", "AlertCheck", "PlannerProject", "AlertSeen", "Alert", "StorageTrash", "DriveUploadDay", "Delivery", "SceneUpload", "OutputFile", "JobEvent", "TaskAttempt", "Task", "MachineToken", "Machine", "Job", "SessaoConta", "User" RESTART IDENTITY CASCADE');
  // As receitas (21/12/2026) como a migration deixa: o Redshift para todos, sem texto.
  await db.$executeRawUnsafe('DELETE FROM "RecipeVersion"');
  await db.$executeRawUnsafe(`DELETE FROM "Recipe" WHERE "id" <> 'c4d-redshift'`);
  await db.$executeRawUnsafe(`UPDATE "Recipe" SET "access" = 'EVERYONE'`);
}

/** O "agora" dos testes, e quantos segundos depois dele. */
export const T0 = new Date('2026-10-12T12:00:00.000Z');
export const at = (seconds: number): Date => new Date(T0.getTime() + seconds * 1000);

export async function makeUser(db: PrismaClient, email: string, role: Role = 'ARTIST'): Promise<UserActor> {
  const user = await db.user.create({ data: { email, role, name: email.split('@')[0] ?? email }, select: { id: true, email: true, role: true } });
  return { kind: 'user', ...user };
}

export function userCtx(db: PrismaClient, user: UserActor, now: Date = T0): Ctx {
  return { db, user, now };
}

export function systemCtx(db: PrismaClient, now: Date): Ctx {
  return { db, user: { kind: 'system', reason: 'test' }, now };
}

export interface TestMachine {
  readonly id: string;
  readonly name: string;
}

export async function makeMachine(db: PrismaClient, name: string, data: { os?: string | null; enabled?: boolean; lastJobId?: string } = {}): Promise<TestMachine> {
  return db.machine.create({ data: { name, kind: 'TOWER', os: data.os === undefined ? 'linux' : data.os, enabled: data.enabled ?? true, lastJobId: data.lastJobId ?? null }, select: { id: true, name: true } });
}

export function machineCtx(db: PrismaClient, machine: TestMachine, now: Date = T0, timing: AgentTiming = DEFAULT_TIMING): AgentCtx {
  return { db, user: { kind: 'machine', id: machine.id, name: machine.name }, now, timing };
}

/**
 * Um job pela regra de verdade (`createJob`), com a cena falsa. Com blocos de 10 frames: os testes da
 * fila foram escritos com eles (o padrão até 16/10/2026, hoje 1), e o bloco ainda existe pela API.
 */
export async function makeJob(ctx: Ctx, input: Partial<CreateJobInput> = {}): Promise<{ id: string; number: number }> {
  const job = await createJob(ctx, { name: 'Test', sceneFile: 'scene.c4d', chunkSize: 10, ...input });
  return { id: job.id, number: job.number };
}

/** O probe "lido" sem máquina: marca a tarefa de probe como feita (para os testes de ordem). */
export async function skipProbes(db: PrismaClient): Promise<void> {
  await db.task.updateMany({ where: { kind: 'PROBE' }, data: { status: 'DONE' } });
}

/** O resultado de um probe, como o `probe.py` manda. */
export function probeJson(inicio: number, fim: number, passo = 1, take = 'Main') {
  const frames = { modo: 'all', inicio, fim, passo };
  return {
    ok: true as const,
    versaoC4D: 2026400,
    render: { largura: 1920, altura: 1080, frames },
    takes: [{ nome: take, atual: true, frames, largura: 1920, altura: 1080 }],
    assets: { total: 8, faltando: 1, faltandoEmUso: 0, lista: [{ arquivo: '1.png', dono: 'Old', usado: false }] },
  };
}
