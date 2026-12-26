/**
 * O SQL CRU DA FILA — e só ele. As regras (o que fazer com a tarefa pega, o aluguel, as três
 * falhas) moram em `src/lib/jobs/queue.ts`; aqui ficam as instruções que o Prisma não escreve:
 * pegar a próxima tarefa de forma atômica e travar linhas na ordem certa.
 *
 * PEGAR TAREFA É ATÔMICO (o desenho do `claimNextJob` de outro app nosso):
 *
 *     UPDATE "Task" … WHERE id = (SELECT … FOR UPDATE OF c SKIP LOCKED LIMIT 1) RETURNING …
 *
 * Entre escolher e marcar não existe janela: duas máquinas pedindo ao mesmo tempo nunca levam a
 * mesma tarefa — a segunda pula a linha travada pela primeira e pega a seguinte. `FOR UPDATE OF c`
 * trava só a TAREFA, e não o job do JOIN: com o job travado junto, o pedido de uma máquina pularia
 * o job inteiro toda vez que outra máquina estivesse mandando sinal de vida nele.
 *
 * A ORDEM DE TRAVA de todo o sistema é: as tarefas, depois o job. Quem segue a ordem nunca fecha um
 * ciclo de espera com outro; o que sobra de raro, o `runInTx` repete. A máquina não entra mais em
 * transação nenhuma da fila (0.8.1): o "último contato" é gravado depois do `COMMIT`
 * (`touchMachineRow`).
 *
 * A TRAVA DO JOB É `FOR NO KEY UPDATE` (0.8.1), e não `FOR UPDATE`: ela não briga com a trava fraca
 * (`FOR KEY SHARE`) que a chave estrangeira pega no job quando alguém grava um arquivo, um evento ou
 * uma tarefa dele. Com isso o job pode ser travado no FIM da transação, depois de gravar os arquivos
 * — e as quatro pistas de um job não ficam em fila no job enquanto cada uma grava os dela.
 *
 * Datas entram como parâmetro (`${now}`): o banco fala UTC (`docker/postgres/init.sql`) e as
 * colunas são `timestamp(3)`, como em outro app nosso.
 */

import { Prisma } from '@prisma/client';

import { DEFAULT_RECIPE } from '@/lib/recipes/ids';

import type { Db, JobStatus, TaskKind, TaskStatus } from './types';

/** O que volta de uma tarefa recém-pega. */
export interface ClaimedTaskRow {
  readonly id: string;
  readonly jobId: string;
  readonly kind: TaskKind;
  readonly index: number;
  readonly frameStart: number | null;
  readonly frameEnd: number | null;
  readonly frameStep: number | null;
  readonly frameCount: number;
  readonly attempts: number;
}

/**
 * O que o pedido aceita (marco 5): `any` é o lado de render de sempre (probe ou render, com o probe
 * na frente); `probe` é o lado de probe; `render` é o lado de render de uma máquina que já segura um
 * probe no outro lado (no máximo um probe por máquina).
 */
export type ClaimKinds = 'any' | 'probe' | 'render';

export interface ClaimArgs {
  readonly machineId: string;
  readonly kinds: ClaimKinds;
  /** O sistema da máquina (`windows`…). `null`: ela só pega job sem exigência de sistema. */
  readonly os: string | null;
  /** O job da última tarefa dela: a cena já está no cache. */
  readonly lastJobId: string | null;
  /** Quem aluga a máquina (marco 7): ela pega os jobs pessoais dessa pessoa. `null`: máquina da empresa. */
  readonly ownerId: string | null;
  /** Aceita job da empresa (marco 7). */
  readonly companyAvailable: boolean;
  /** Os jobs que a máquina não pega agora: a cena deles não coube no disco dela (0.12.0). */
  readonly skipJobs?: readonly string[];
  /** Marco 10: o agente sabe fazer upscale; o lado de render também pega tarefa UPSCALE. */
  readonly upscale?: boolean;
  /**
   * As receitas (21/12/2026), já com o switch da máquina e o `OFF` aplicados (`claimOnce`): as dos
   * jobs cujos frames a máquina pega agora (padrão: só o Redshift).
   */
  readonly recipes?: readonly string[];
  /** As cenas que o lado de probe lê (`.c4d`, `.blend`, etapa 5); padrão: só o `.c4d`. */
  readonly probeScenes?: readonly string[];
  /**
   * A versão do Redshift da máquina (13/11/2026). Sabida, ela só pega frame de job sem versão ou da mesma
   * versão. `null`: o agente não sabe (o de antes), e pega como sempre.
   */
  readonly redshiftVersion?: string | null;
  readonly now: Date;
  readonly leaseUntil: Date;
}

/**
 * Pega a próxima tarefa para a máquina e a marca RUNNING com ela, numa instrução só.
 *
 * QUEM PODE SER PEGO: tarefa QUEUED cujo job deixa — o probe roda com o job em DRAFT, QUEUED ou
 * RENDERING (o rascunho já pode ler a cena); o render, só com o job mandado (QUEUED ou
 * RENDERING). PAUSED não entrega nada novo. Job com `requiresOs` só vai para máquina daquele
 * sistema. PARA QUEM (marco 7): job da empresa só vai para máquina com `companyAvailable`; job pessoal,
 * só para as máquinas do dono dele.
 *
 * A ORDEM (notas internas): o probe primeiro; depois a prioridade do job (maior
 * antes); depois, a tarefa que ESTA máquina já falhou vai para o fim da fila dela (uma tentativa
 * FAILED dela na tarefa); depois o mesmo job que a máquina fez por último (a cena e as texturas
 * estão no cache dela); depois o prazo (mais cedo antes, sem prazo por último); depois quem foi
 * mandado antes (o rascunho conta da criação); depois o número do job e a ordem dos frames — o
 * primeiro frame da tarefa, e só então o índice: desde o marco 5, o resto de uma tarefa que cedeu
 * nasce com o maior índice do job + 1, e a ordem dos frames o põe de volta no lugar dele.
 *
 * OS DOIS LADOS (marco 5): `kinds` diz o que este pedido aceita — o lado de probe só pega probe.
 *
 * OS PULOS (0.12.0): os jobs de `skipJobs` ficam de fora — a cena deles não coube no disco da
 * máquina, e outra pega.
 *
 * O UPSCALE (marco 10): a tarefa UPSCALE vai pelo lado de render, como o render, e só para o agente que
 * sabe fazer (`upscale`). Na mesma ordem: a prioridade do job decide.
 *
 * AS RECEITAS (21/12/2026): o frame de um job só sai para a máquina que pega a receita dele (`recipes`).
 *
 * O REDSHIFT (13/11/2026): o frame de um job que já tem versão do Redshift (`Job.redshiftVersion`, a da
 * primeira máquina de versão sabida que pegou um frame dele) só sai para máquina dessa versão, ou para a de
 * versão não sabida. Duas versões no mesmo job mudam o material de um frame para o outro: o metal da
 * Lagoon SH013 (#390) piscava entre o 2026.7 da VM e o 2026.9 das torres.
 *
 * O "fim da fila dela" é preferência, não exclusão: sem outra tarefa que ela possa pegar, a mesma
 * máquina tenta de novo. Sem isso, a preferência pelo job da máquina devolvia a tarefa que falhou
 * para quem falhou, e as três tentativas queimavam na mesma torre (o "bad worker" do Deadline).
 */
export async function claimNextTaskRow(db: Db, args: ClaimArgs): Promise<ClaimedTaskRow | null> {
  const probes = args.kinds !== 'render';
  const renders = args.kinds !== 'probe';
  const upscales = renders && args.upscale === true;
  const recipes = renders ? [...(args.recipes ?? [DEFAULT_RECIPE])] : [];
  const probeScenes = [...(args.probeScenes ?? ['.c4d'])];
  const redshiftVersion = args.redshiftVersion ?? null;
  const skip = args.skipJobs ?? [];
  const skipped = skip.length === 0 ? Prisma.empty : Prisma.sql`AND j."id" NOT IN (${Prisma.join([...skip])})`;
  const rows = await db.$queryRaw<ClaimedTaskRow[]>`
    UPDATE "Task" AS t
       SET "status" = 'RUNNING'::"TaskStatus",
           "machineId" = ${args.machineId},
           "leaseUntil" = ${args.leaseUntil},
           "attempts" = t."attempts" + 1,
           "framesDone" = 0,
           "startedAt" = ${args.now},
           "finishedAt" = NULL,
           "updatedAt" = ${args.now}
     WHERE t."id" = (
       SELECT c."id"
         FROM "Task" AS c
         JOIN "Job" AS j ON j."id" = c."jobId"
        WHERE c."status" = 'QUEUED'::"TaskStatus"
          AND (
                (c."kind" = 'PROBE'::"TaskKind" AND ${probes}::boolean
                 AND j."status" IN ('DRAFT'::"JobStatus", 'QUEUED'::"JobStatus", 'RENDERING'::"JobStatus")
                 AND lower(substring(j."sceneFile" from '\.[A-Za-z0-9]+$')) = ANY(${probeScenes}::text[]))
             OR (c."kind" = 'RENDER'::"TaskKind" AND ${renders}::boolean
                 AND j."status" IN ('QUEUED'::"JobStatus", 'RENDERING'::"JobStatus")
                 AND j."recipeId" = ANY(${recipes}::text[])
                 AND (j."recipeId" <> ${DEFAULT_RECIPE}
                      OR j."redshiftVersion" IS NULL OR ${redshiftVersion}::text IS NULL OR j."redshiftVersion" = ${redshiftVersion}::text))
             OR (c."kind" = 'UPSCALE'::"TaskKind" AND ${upscales}::boolean
                 AND j."status" IN ('QUEUED'::"JobStatus", 'RENDERING'::"JobStatus"))
              )
          AND (j."requiresOs" IS NULL OR j."requiresOs" = ${args.os})
          AND (
                (j."billing" = 'COMPANY'::"JobBilling" AND ${args.companyAvailable}::boolean)
             OR (j."billing" = 'PERSONAL'::"JobBilling" AND j."ownerId" = ${args.ownerId})
              )
          ${skipped}
        ORDER BY (c."kind" = 'PROBE'::"TaskKind") DESC,
                 j."priority" DESC,
                 EXISTS (SELECT 1 FROM "TaskAttempt" AS a
                          WHERE a."taskId" = c."id" AND a."machineId" = ${args.machineId}
                            AND a."outcome" = 'FAILED'::"AttemptOutcome") ASC,
                 (j."id" = ${args.lastJobId}) IS TRUE DESC,
                 j."deadline" ASC NULLS LAST,
                 COALESCE(j."submittedAt", j."createdAt") ASC,
                 j."number" ASC,
                 c."frameStart" ASC NULLS FIRST,
                 c."index" ASC
        LIMIT 1
        FOR UPDATE OF c SKIP LOCKED
     )
    RETURNING t."id", t."jobId", t."kind"::text AS "kind", t."index", t."frameStart", t."frameEnd",
              t."frameStep", t."frameCount", t."attempts"`;
  return rows[0] ?? null;
}

/**
 * Trava a linha do job até o fim da transação (`FOR NO KEY UPDATE`) e devolve o status dele (`null`:
 * não existe). Depois desta instrução, as próximas da transação veem tudo o que as outras gravaram
 * antes de soltar o job — é o que deixa recontar as tarefas sem perder ninguém.
 */
export async function lockJobRow(db: Db, jobId: string): Promise<JobStatus | null> {
  const rows = await db.$queryRaw<Array<{ status: JobStatus }>>`
    SELECT "status"::text AS "status" FROM "Job" WHERE "id" = ${jobId} FOR NO KEY UPDATE`;
  return rows[0]?.status ?? null;
}

/**
 * `lockJobRow` que NÃO espera: trava o job se ninguém o segura agora, e diz se conseguiu. É o sinal
 * de vida com progresso (0.8.1): o job ocupado não segura a renovação do aluguel.
 */
export async function tryLockJobRow(db: Db, jobId: string): Promise<boolean> {
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "Job" WHERE "id" = ${jobId} FOR NO KEY UPDATE SKIP LOCKED`;
  return rows.length > 0;
}

/** O job e a conta das tarefas dele, numa ida só (`readJobTally`). */
export interface JobTallyRow {
  readonly status: JobStatus;
  readonly startedAt: Date | null;
  readonly finishedAt: Date | null;
  readonly tasksTotal: number;
  readonly tasksDone: number;
  readonly tasksFailed: number;
  readonly framesDone: number;
  /** As tarefas de RENDER por status, e os frames das feitas e das que rodam. */
  readonly queued: number;
  readonly running: number;
  readonly done: number;
  readonly failed: number;
  readonly canceled: number;
  readonly frames: number;
  /** O probe do job falhou de vez. */
  readonly probeFailed: boolean;
  /** Marco 10: o que o job é e o upscale dele. */
  readonly kind: 'RENDER' | 'UPSCALE';
  readonly upscale: number | null;
  /** As tarefas UPSCALE por status, e as imagens das feitas e das que rodam. */
  readonly upQueued: number;
  readonly upRunning: number;
  readonly upDone: number;
  readonly upFailed: number;
  readonly upCanceled: number;
  readonly upFrames: number;
}

/**
 * O job (o relógio e os contadores gravados) e a CONTA das tarefas dele, numa instrução só — antes
 * eram quatro idas ao banco com o job travado. Chamada com o job JÁ travado nesta transação: a conta
 * vê o que as outras transações gravaram antes de soltá-lo, e o que esta gravou.
 */
export async function readJobTally(db: Db, jobId: string): Promise<JobTallyRow | null> {
  const rows = await db.$queryRaw<JobTallyRow[]>`
    SELECT j."status"::text AS "status", j."startedAt", j."finishedAt",
           j."tasksTotal", j."tasksDone", j."tasksFailed", j."framesDone",
           j."kind"::text AS "kind", j."upscale",
           t."queued", t."running", t."done", t."failed", t."canceled", t."frames", t."probeFailed",
           t."upQueued", t."upRunning", t."upDone", t."upFailed", t."upCanceled", t."upFrames"
      FROM "Job" AS j,
           LATERAL (
             SELECT (count(*) FILTER (WHERE "kind" = 'RENDER' AND "status" = 'QUEUED'))::int AS "queued",
                    (count(*) FILTER (WHERE "kind" = 'RENDER' AND "status" = 'RUNNING'))::int AS "running",
                    (count(*) FILTER (WHERE "kind" = 'RENDER' AND "status" = 'DONE'))::int AS "done",
                    (count(*) FILTER (WHERE "kind" = 'RENDER' AND "status" = 'FAILED'))::int AS "failed",
                    (count(*) FILTER (WHERE "kind" = 'RENDER' AND "status" = 'CANCELED'))::int AS "canceled",
                    (COALESCE(sum("framesDone") FILTER (WHERE "kind" = 'RENDER' AND "status" IN ('RUNNING', 'DONE')), 0))::int AS "frames",
                    COALESCE(bool_or("kind" = 'PROBE' AND "status" = 'FAILED'), false) AS "probeFailed",
                    (count(*) FILTER (WHERE "kind" = 'UPSCALE' AND "status" = 'QUEUED'))::int AS "upQueued",
                    (count(*) FILTER (WHERE "kind" = 'UPSCALE' AND "status" = 'RUNNING'))::int AS "upRunning",
                    (count(*) FILTER (WHERE "kind" = 'UPSCALE' AND "status" = 'DONE'))::int AS "upDone",
                    (count(*) FILTER (WHERE "kind" = 'UPSCALE' AND "status" = 'FAILED'))::int AS "upFailed",
                    (count(*) FILTER (WHERE "kind" = 'UPSCALE' AND "status" = 'CANCELED'))::int AS "upCanceled",
                    (COALESCE(sum("framesDone") FILTER (WHERE "kind" = 'UPSCALE' AND "status" IN ('RUNNING', 'DONE')), 0))::int AS "upFrames"
               FROM "Task" WHERE "jobId" = j."id"
           ) AS t
     WHERE j."id" = ${jobId}`;
  return rows[0] ?? null;
}

/**
 * Soma `delta` frames feitos ao job, numa instrução (os frames ao vivo e o sinal de vida, 0.8.1). A
 * linha do job fica travada só desta instrução até o `COMMIT`. Certo junto com a recontagem: quem
 * reconta trava o job antes de contar, e esta soma espera por ele (e vice-versa) — nenhuma das duas
 * perde a outra.
 */
export async function addJobFrames(db: Db, jobId: string, delta: number, now: Date): Promise<void> {
  if (delta === 0) return;
  await db.$executeRaw`UPDATE "Job" SET "framesDone" = "framesDone" + ${delta}, "updatedAt" = ${now} WHERE "id" = ${jobId}`;
}

/** Trava as tarefas do job nestes status (na ordem do índice) e devolve os ids. */
export async function lockTaskRows(db: Db, jobId: string, statuses: readonly TaskStatus[]): Promise<string[]> {
  if (statuses.length === 0) return [];
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "Task"
     WHERE "jobId" = ${jobId} AND "status"::text IN (${Prisma.join([...statuses])})
     ORDER BY "index"
       FOR UPDATE`;
  return rows.map((row) => row.id);
}

/**
 * Trava a tarefa SE ela estiver rodando nesta máquina. É a porta de toda escrita do agente sobre
 * uma tarefa (sinal de vida, fim, falha): `false` quer dizer "não é mais sua", e nada muda.
 */
export async function lockHeldTask(db: Db, taskId: string, machineId: string): Promise<boolean> {
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "Task"
     WHERE "id" = ${taskId} AND "machineId" = ${machineId} AND "status" = 'RUNNING'::"TaskStatus"
       FOR UPDATE`;
  return rows.length > 0;
}

/** O que o sinal de vida, o frame ao vivo e o fim leem da tarefa que travam. */
export interface HeldTaskRow {
  readonly id: string;
  readonly jobId: string;
  readonly jobNumber: number;
  readonly kind: TaskKind;
  readonly frameStart: number | null;
  readonly frameEnd: number | null;
  readonly frameStep: number | null;
  readonly frameCount: number;
  readonly framesDone: number;
  readonly framesSaved: number;
  readonly yieldRequestedAt: Date | null;
}

/**
 * `lockHeldTask` que já devolve a tarefa (e o número do job), numa ida só: trava SÓ a tarefa
 * (`FOR UPDATE OF t`), nunca o job. `null`: a tarefa não roda mais nesta máquina.
 */
export async function lockHeldTaskRow(db: Db, taskId: string, machineId: string): Promise<HeldTaskRow | null> {
  const rows = await db.$queryRaw<HeldTaskRow[]>`
    SELECT t."id", t."jobId", j."number" AS "jobNumber", t."kind"::text AS "kind", t."frameStart", t."frameEnd",
           t."frameStep", t."frameCount", t."framesDone", t."framesSaved", t."yieldRequestedAt"
      FROM "Task" AS t
      JOIN "Job" AS j ON j."id" = t."jobId"
     WHERE t."id" = ${taskId} AND t."machineId" = ${machineId} AND t."status" = 'RUNNING'::"TaskStatus"
       FOR UPDATE OF t`;
  return rows[0] ?? null;
}

/**
 * Trava a tarefa se ela ainda estiver rodando, PULANDO se outra transação a segura (um sinal de
 * vida chegando agora): é o worker devolvendo tarefa de máquina que sumiu, e ele não briga com a
 * máquina que acabou de provar que está viva.
 */
export async function lockRunningTaskSkipLocked(db: Db, taskId: string): Promise<boolean> {
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "Task"
     WHERE "id" = ${taskId} AND "status" = 'RUNNING'::"TaskStatus"
       FOR UPDATE SKIP LOCKED`;
  return rows.length > 0;
}

/**
 * O ÚLTIMO CONTATO da máquina (`lastSeenAt`, e o `lastJobId` quando vem), FORA das transações da
 * fila (0.8.1): antes ele era a última escrita de cada uma, e as quatro pistas e o lado de probe de
 * uma máquina faziam fila na mesma linha. Grava no máximo uma vez a cada `minGapSeconds` (o
 * `lastJobId` novo grava sempre). É também o sinal que o worker usa para saber se o servidor está
 * ouvindo as máquinas (`src/lib/jobs/silence.ts`).
 */
export async function touchMachineRow(db: Db, machineId: string, now: Date, minGapSeconds: number, lastJobId?: string): Promise<void> {
  const since = new Date(now.getTime() - minGapSeconds * 1000);
  if (lastJobId === undefined) {
    await db.$executeRaw`
      UPDATE "Machine" SET "lastSeenAt" = ${now}, "updatedAt" = ${now}
       WHERE "id" = ${machineId} AND ("lastSeenAt" IS NULL OR "lastSeenAt" < ${since})`;
    return;
  }
  await db.$executeRaw`
    UPDATE "Machine" SET "lastSeenAt" = ${now}, "lastJobId" = ${lastJobId}, "updatedAt" = ${now}
     WHERE "id" = ${machineId}
       AND ("lastSeenAt" IS NULL OR "lastSeenAt" < ${since} OR "lastJobId" IS DISTINCT FROM ${lastJobId})`;
}

/** O último contato de qualquer máquina com o servidor (`null`: nenhuma máquina falou ainda). */
export async function lastMachineContact(db: Db): Promise<Date | null> {
  const rows = await db.$queryRaw<Array<{ at: Date | null }>>`SELECT max("lastSeenAt") AS "at" FROM "Machine"`;
  return rows[0]?.at ?? null;
}
