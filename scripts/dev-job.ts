/**
 * Cria um job de teste no banco LOCAL, com uma cena falsa e a tarefa de probe (todo job nasce com
 * uma). A cena de verdade, pelo R2, vem do "New job" do painel (marco 4); este é o atalho de dev.
 *
 *   npm run dev:job -- --name "Teste" --frames 1-100 --chunk 10 --submit
 *   npm run dev:job -- --name "Da cena" --submit              # sem --frames: vêm do probe
 *
 * Opções: --priority 0..100 (padrão 50) · --owner email (padrão admin@example.com; criado se não
 * existir, ADMIN para admin@…, ARTIST para o resto, ou --role) · --deadline 2026-10-20 (ou ISO
 * completo) · --take Main · --os windows|linux|macos · --scene arquivo.c4d.
 *
 * CENA DE VERDADE (para o agente de verdade, marco 3): `--scene-key file:/caminho/absoluto` aponta
 * para um `.c4d`, um `.zip` ou uma pasta DESTA máquina. O `sceneFile` vira o nome do arquivo (ou o
 * `--scene`), e, num arquivo, o tamanho e o SHA-256 são os de verdade — o agente confere o hash ao
 * copiar a cena. Só o agente com `allowLocalScenes` (o `npm run agent:dev`) aceita essa chave.
 *
 *   npm run dev:job -- --name "Teste" --scene-key file:$PWD/tests/fixtures/rende-teste.c4d --chunk 4 --submit
 *
 * Passa pelo MESMO `createJob` do painel, como a pessoa dona (as travas de prioridade valem).
 * Só roda contra um Postgres desta máquina (`src/lib/dev/local-database.ts`).
 */
import 'dotenv/config';

import { createHash, randomInt } from 'node:crypto';
import { createReadStream, statSync } from 'node:fs';
import { basename } from 'node:path';

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, type Role } from '@prisma/client';

import { fileKeyPath } from '../agent/scene-key';
import type { Ctx } from '../src/lib/ctx';
import { assertLocalDevelopment } from '../src/lib/dev/local-database';
import { createJob } from '../src/lib/jobs/commands';

const DATABASE_URL = assertLocalDevelopment('dev:job', process.env);

const argv = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const has = (name: string): boolean => argv.includes(`--${name}`);

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DATABASE_URL }) });

/** `2026-10-20` é o fim do dia em São Paulo; o resto tem que ser ISO completo. */
function deadlineOf(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  return /^\d{4}-\d{2}-\d{2}$/u.test(raw) ? `${raw}T23:59:00-03:00` : raw;
}

async function owner(email: string): Promise<{ id: string; email: string; role: Role }> {
  const role = (flag('role')?.toUpperCase() ?? (email.startsWith('admin@') ? 'ADMIN' : 'ARTIST')) as Role;
  return prisma.user.upsert({
    where: { email },
    update: {},
    create: { email, role, name: email.split('@')[0] ?? email },
    select: { id: true, email: true, role: true },
  });
}

async function sha256(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** A cena: a de verdade (`--scene-key file:…`), ou uma de mentira com tamanho e hash quaisquer. */
async function scene(name: string): Promise<{ sceneFile: string; sceneKey: string | null; sceneBytes: number | null; sceneHash: string | null }> {
  const key = flag('scene-key');
  if (key === undefined) {
    const sceneFile = flag('scene') ?? `${name.replace(/[^A-Za-z0-9]+/gu, '_').replace(/^_|_$/gu, '') || 'scene'}.c4d`;
    return { sceneFile, sceneKey: null, sceneBytes: randomInt(50, 500) * 1024 * 1024, sceneHash: createHash('sha256').update(`${sceneFile}:${Date.now()}`).digest('hex') };
  }
  const path = fileKeyPath(key, process.platform === 'win32');
  if (path === null) throw new Error(`--scene-key takes file: and an absolute path, like file:/Users/me/scenes/shot.c4d; got "${key}".`);
  let info;
  try {
    info = statSync(path);
  } catch {
    throw new Error(`--scene-key points to ${path}, which does not exist.`);
  }
  const sceneFile = flag('scene') ?? basename(path);
  if (!info.isFile()) return { sceneFile, sceneKey: key, sceneBytes: null, sceneHash: null };
  return { sceneFile, sceneKey: key, sceneBytes: info.size, sceneHash: await sha256(path) };
}

async function main(): Promise<void> {
  const name = flag('name') ?? 'Test job';
  const user = await owner((flag('owner') ?? 'admin@example.com').trim().toLowerCase());
  const ctx: Ctx = { db: prisma, user: { kind: 'user', id: user.id, email: user.email, role: user.role }, now: new Date() };
  const { sceneFile, sceneKey, sceneBytes, sceneHash } = await scene(name);

  const job = await createJob(ctx, {
    name,
    sceneFile,
    // Sem `--scene-key`, a cena é de mentira (a cena de verdade pelo R2 vem do "New job" do painel).
    sceneKey,
    sceneBytes,
    sceneHash,
    c4dVersion: '2026.4',
    take: flag('take') ?? null,
    requiresOs: flag('os') ?? null,
    frames: flag('frames') ?? null,
    chunkSize: Number(flag('chunk') ?? 1),
    priority: Number(flag('priority') ?? 50),
    deadline: deadlineOf(flag('deadline')),
    submit: has('submit'),
  });

  const row = await prisma.job.findUniqueOrThrow({ where: { id: job.id }, select: { frameList: true, frameCount: true, tasksTotal: true } });
  const frames = row.frameList === null ? 'from the scene (after the probe)' : `${row.frameList} (${row.frameCount} frames, ${row.tasksTotal} tasks)`;
  console.log(`\n  Job #${job.number}  ${name}  [${job.status}]`);
  console.log(`  Owner   ${user.email}`);
  console.log(`  Scene   ${sceneKey ?? `${sceneFile} (fake)`}`);
  console.log(`  Frames  ${frames}`);
  console.log(`  Open    ${(process.env['AUTH_URL'] ?? 'http://localhost:3005').replace(/\/+$/u, '')}/jobs/${job.number}\n`);
}

main()
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => void prisma.$disconnect());
