/**
 * O WORKER — o processo de fundo do Rende, separado do painel (o desenho do `worker/index.ts` do
 * outro app nosso).
 *
 *   npm run worker                    # dev: DATABASE_URL e S3_* no .env
 *   npm run worker -- --backup-now    # um backup do banco agora, e sai
 *
 * O LAÇO (marco 2): a cada 15 s, devolve para a fila as tarefas com o aluguel vencido — a máquina
 * que sumiu (luz, rede) sem avisar. Elas voltam como LOST, que não conta como falha
 * (`reclaimExpiredLeases`, em `src/lib/jobs/queue.ts`).
 *
 * O SILÊNCIO GERAL (0.8.1, a queda de 13/10/2026): se NENHUMA máquina chega ao servidor há 45 s, o
 * problema é do servidor, e não delas — o vencimento dos aluguéis espera até elas voltarem a ser
 * ouvidas, e cada tarefa ganha um aluguel inteiro, contado da volta (`src/lib/jobs/silence.ts`). O
 * estado mora aqui, na memória do worker; ao subir, ele espera um aluguel antes de vencer qualquer um.
 *
 * A URGÊNCIA (marco 5): na mesma volta, depois de devolver as perdidas, pede para as máquinas certas
 * cederem para os jobs urgentes que esperam sem máquina livre (`requestYields`, em
 * `src/lib/jobs/preempt.ts`). A máquina fica sabendo pelo sinal de vida (`yield: true`).
 *
 * O BACKUP (marco 4): de hora em hora (o primeiro 5 min depois de subir), `pg_dump -Fc` para o R2
 * em `backups/rende-<data>.dump` (`worker/backup.ts`). Ele corre ao lado do laço, sem segurá-lo, e
 * registra a chave e o tamanho no log; o que falhou tenta de novo em 10 min. Sem o bucket (`S3_*`),
 * não há backup, e o log diz isso uma vez.
 *
 * A ENTREGA NO DRIVE (0.9.0): um terceiro laço, também ao lado, leva uma entrega de cada vez — o job
 * que ficou DONE (ou que alguém pediu) zipado do R2 direto num upload retomável do Drive
 * (`worker/delivery.ts`). Sem a conta do Drive (`DRIVE_*`), fica desligada e o log diz por quê. O
 * autoscaler entra no marco dele.
 *
 * O MARCO 6, na mesma volta: esvazia a lixeira do R2 (o que um job apagado deixou,
 * `src/lib/storage/trash.ts`) e, uma vez por minuto, manda o email de "máquina caiu" (a torre ligada
 * no painel sem sinal há 10 min, `src/lib/machines/down-alert.ts`) para `ALERT_EMAILS`, pelo SMTP de
 * `SMTP_URL`. Sem SMTP em produção, o alerta fica desligado e o log diz isso uma vez; no dev, o email
 * vira arquivo em `.dev-outbox/`.
 *
 * DESLIGAR LIMPO: SIGTERM (deploy) ou SIGINT (Ctrl-C) terminam a volta em andamento e saem; a
 * espera entre voltas é interrompida na hora, e a entrega em curso para e volta para a fila (com o
 * ponto de retomada). Se o processo morrer de vez, nada se perde: a
 * próxima volta, de outro processo, devolve o que venceu.
 *
 * `WORKER_TICK_MS` troca o intervalo (só para teste); o padrão é o sinal de vida do agente.
 */

// PRIMEIRO import, de propósito: o `.env` tem que estar carregado antes de `db/client` ser
// avaliado. No container as variáveis vêm do compose e o dotenv não sobrescreve nada.
import 'dotenv/config';

import { hostname } from 'node:os';
import { join } from 'node:path';

import { HEARTBEAT_SECONDS } from '@/lib/agent/protocol';
import { agentTiming } from '@/lib/agent/timing';
import { BACKUP_FIRST_DELAY_MS, nextBackupAt } from '@/lib/backup/backup';
import { cloudsFromEnv } from '@/lib/cloud/env';
import { ALERT_CHECK_EVERY_MS, runAlertCheck } from '@/lib/alerts/check';
import { plannerFromEnv } from '@/lib/planner/client';
import { cloudAlertMail, cloudTick, CREDIT_MIN_CENTS, IDLE_MINUTES, markCloudAlerted } from '@/lib/cloud/vms';
import type { Ctx } from '@/lib/ctx';
import { db } from '@/lib/db/client';
import { requestYields } from '@/lib/jobs/preempt';
import { lastAgentContact, reclaimExpiredLeases } from '@/lib/jobs/queue';
import { holdsLease, silenceAtStart, watchSilence, type SilenceWatch } from '@/lib/jobs/silence';
import { downAlertMail, findDownMachines, markDownAlerted } from '@/lib/machines/down-alert';
import { checkMachineHealth, healthAlertMail, markHealthAlerted, rearmHealthAlerts } from '@/lib/machines/health-alerts';
import { emailList, mailerFromEnv, outboxMailer, type Mailer } from '@/lib/notify/mailer';
import { readRecipeFiles } from '@/lib/recipes/files';
import { syncBuiltInRecipes } from '@/lib/recipes/store';
import { backupStorage, serverStorage } from '@/lib/storage/server';
import { emptyTrash } from '@/lib/storage/trash';

import { runBackup } from './backup';
import { startDeliveryLoop, type DeliveryLoop } from './delivery';

const TICK_MS = Number(process.env['WORKER_TICK_MS'] ?? HEARTBEAT_SECONDS * 1000);
const WORKER_ID = `${hostname()}:${process.pid}`;

let stopping = false;
let wake: (() => void) | null = null;
let deliveries: DeliveryLoop | null = null;

function log(level: 'info' | 'warn' | 'error', msg: string, extra: Record<string, unknown> = {}): void {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, svc: 'worker', msg, ...extra });
  if (level === 'info') process.stdout.write(`${line}\n`);
  else console.error(line);
}

function systemCtx(reason: string): Ctx {
  return { db, user: { kind: 'system', reason }, now: new Date() };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Espera `ms`, ou menos, se um sinal pedir para parar. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      wake = null;
      resolve();
    }, ms);
    wake = () => {
      clearTimeout(timer);
      wake = null;
      resolve();
    };
  });
}

/** O último silêncio geral que este worker viu (`silence.ts`): ao subir, um que acaba agora. */
let silence: SilenceWatch = silenceAtStart(new Date());
/** Quantas tarefas esperaram na volta anterior (o log só fala quando muda). */
let heldBefore = 0;

async function reclaim(): Promise<void> {
  const timing = agentTiming();
  const ctx = systemCtx('worker.lost-tasks');
  const contact = await lastAgentContact(ctx);
  const before = silence;
  silence = watchSilence(silence, ctx.now, contact, timing);
  if (before.until !== null && silence.until === null) {
    log('warn', 'no machine heard: holding lease expiry until machines are heard again', { lastContact: contact?.toISOString() ?? null });
  } else if (before.until === null && silence.until !== null && silence.from !== null) {
    log('info', 'machines heard again: expired leases wait one more lease', { silentSeconds: Math.round((silence.until.getTime() - silence.from.getTime()) / 1000), waitUntil: new Date(silence.until.getTime() + timing.leaseSeconds * 1000).toISOString() });
  }
  const { requeued, held } = await reclaimExpiredLeases(ctx, (leaseUntil) => holdsLease(silence, ctx.now, leaseUntil, timing));
  if (requeued > 0) log('info', 'tasks back in the queue (machine stopped responding)', { tasks: requeued });
  if (held !== heldBefore) log(held > 0 ? 'warn' : 'info', held > 0 ? 'expired leases held: no machine heard since they ran out' : 'no expired lease held anymore', { tasks: held });
  heldBefore = held;
}

async function tick(): Promise<void> {
  await reclaim();
  const yields = await requestYields(systemCtx('worker.urgent'), agentTiming());
  if (yields.length > 0) {
    log('info', 'machines asked to make room for urgent jobs', { tasks: yields.length, jobs: [...new Set(yields.map((pick) => pick.forJobNumber))] });
  }
  await trash();
  await downAlerts();
  await healthAlerts();
  await cloud();
  await farmAlerts();
}

// ─────────────────────────────── Os alertas da farm (marco 12) ───────────────────────────────

/** O primeiro 1 min depois de subir (as máquinas voltam a falar), depois de 5 em 5. */
let farmAlertsDue = Date.now() + 60_000;
let plannerOffLogged = false;

/**
 * A conferência dos alertas (`src/lib/alerts/check.ts`): o Planner a cada 15 min, os critérios a cada 5. O que
 * nasce ou sobe de nível vira aviso no app desktop dos admins (pelo `/api/desktop/summary`). Sem o Planner
 * (`PLANNER_MCP_URL` e `PLANNER_MCP_TOKEN`), os critérios valem crus, e o log diz isso uma vez.
 */
async function farmAlerts(): Promise<void> {
  if (Date.now() < farmAlertsDue) return;
  farmAlertsDue = Date.now() + ALERT_CHECK_EVERY_MS;
  const planner = plannerFromEnv();
  if (planner === null && !plannerOffLogged) log('warn', 'farm alerts: Planner is not connected (PLANNER_MCP_URL, PLANNER_MCP_TOKEN), so the deliveries do not filter them');
  plannerOffLogged = planner === null;
  try {
    const round = await runAlertCheck(systemCtx('worker.alerts'), { planner, clouds: cloudsFromEnv() });
    if (typeof round.planner === 'object') log('warn', 'farm alerts: could not read Planner (using the last copy)', { error: round.planner.error });
    if (round.created + round.resolved > 0) log('info', 'farm alerts checked', { created: round.created, updated: round.updated, resolved: round.resolved, open: round.findings });
  } catch (error) {
    log('error', 'farm alerts: the check failed (trying again in 5 minutes)', { error: messageOf(error) });
  }
}

// ─────────────────────────────── A nuvem (marco 11) ───────────────────────────────

/**
 * As máquinas da nuvem: a subida parada há 15 min é apagada; a pronta parada há 15 min é desligada; com o
 * crédito da Shadeform abaixo de US$ 5, as dela são desligadas (sem alerta, a pedido do time); a que
 * devolveu a licença (ou não respondeu em 5 min) é apagada no provedor; o que deu errado vira email. Cada VM
 * pelo provedor em que nasceu (a Massed ou a Shadeform); a de um provedor sem a chave no `.env` vira erro no log.
 */
async function cloud(): Promise<void> {
  const ctx = systemCtx('worker.cloud');
  const round = await cloudTick(ctx, cloudsFromEnv());
  if (round.stopped.length > 0) log('info', `cloud machines idle for ${IDLE_MINUTES} minutes: shutting down`, { machines: round.stopped });
  if (round.outOfCredit.length > 0) log('warn', `cloud credit under US$ ${CREDIT_MIN_CENTS / 100}: shutting down (the licenses go back first)`, { machines: round.outOfCredit });
  if (round.deleted.length > 0) log('info', 'cloud VMs deleted', { machines: round.deleted });
  if (round.errors.length > 0) log('warn', 'cloud machines: something to try again', { errors: round.errors });
  if (round.alerts.length === 0) return;
  const to = emailList(process.env['ALERT_EMAILS']);
  const mailer = alertMailer();
  if (to.length === 0 || mailer === null) {
    await markCloudAlerted(ctx, round.alerts);
    return;
  }
  try {
    await mailer.send(cloudAlertMail(round.alerts, to, process.env['AUTH_URL'] ?? 'http://localhost:3005'));
    await markCloudAlerted(ctx, round.alerts);
    log('warn', 'cloud machine email sent', { machines: round.alerts.map((alert) => alert.machine), to: to.length });
  } catch (error) {
    log('error', 'cloud machine email failed (trying again next round)', { error: messageOf(error) });
  }
}

// ─────────────────────────────── A lixeira do R2 (marco 6) ───────────────────────────────

async function trash(): Promise<void> {
  const storage = serverStorage();
  if (storage === undefined) return;
  const round = await emptyTrash(systemCtx('worker.trash'), storage);
  if (round.removed + round.kept > 0) log('info', 'deleted files of deleted jobs from the farm storage', { removed: round.removed, keptInUse: round.kept });
  if (round.failed > 0) log('warn', 'some files of deleted jobs could not be deleted yet', { failed: round.failed, error: round.error });
}

// ─────────────────────────────── "Máquina caiu" (marco 6) ───────────────────────────────

const ALERT_EVERY_MS = 60_000;
let alertDue = 0;
let healthDue = 0;
let alertOffLogged = false;

/** O remetente do alerta: o SMTP; no dev sem SMTP, o arquivo; em produção sem SMTP, nenhum. */
function alertMailer(): Mailer | null {
  return mailerFromEnv() ?? (process.env['NODE_ENV'] === 'production' ? null : outboxMailer('.dev-outbox'));
}

async function downAlerts(): Promise<void> {
  if (Date.now() < alertDue) return;
  alertDue = Date.now() + ALERT_EVERY_MS;
  const to = emailList(process.env['ALERT_EMAILS']);
  const mailer = alertMailer();
  if (to.length === 0 || mailer === null) {
    if (!alertOffLogged) log('warn', 'machine-down emails are off: set SMTP_URL, EMAIL_FROM and ALERT_EMAILS');
    alertOffLogged = true;
    return;
  }
  const ctx = systemCtx('worker.down-alert');
  const down = await findDownMachines(ctx);
  if (down.length === 0) return;
  try {
    await mailer.send(downAlertMail(down, to, ctx.now, process.env['AUTH_URL'] ?? 'http://localhost:3005'));
    await markDownAlerted(ctx, down);
    log('warn', 'machine-down email sent', { machines: down.map((machine) => machine.name), to: to.length });
  } catch (error) {
    log('error', 'machine-down email failed (trying again in a minute)', { machines: down.map((machine) => machine.name), error: messageOf(error) });
  }
}

/**
 * Os alertas da máquina (marco 9): disco quase cheio, placa quente, falhas seguidas — uma vez por
 * minuto, junto com o "máquina caiu", e só com o SMTP e `ALERT_EMAILS` (sem eles, o aviso no log já saiu).
 */
async function healthAlerts(): Promise<void> {
  if (Date.now() < healthDue) return;
  healthDue = Date.now() + ALERT_EVERY_MS;
  const to = emailList(process.env['ALERT_EMAILS']);
  const mailer = alertMailer();
  if (to.length === 0 || mailer === null) return;
  const ctx = systemCtx('worker.health-alert');
  const { alerts, rearm } = await checkMachineHealth(ctx);
  if (rearm.length > 0) await rearmHealthAlerts(ctx, rearm);
  if (alerts.length === 0) return;
  try {
    await mailer.send(healthAlertMail(alerts, to, process.env['AUTH_URL'] ?? 'http://localhost:3005'));
    await markHealthAlerted(ctx, alerts);
    log('warn', 'machine alert email sent', { alerts: alerts.map((alert) => `${alert.name}: ${alert.kind}`), to: to.length });
  } catch (error) {
    log('error', 'machine alert email failed (trying again in a minute)', { alerts: alerts.map((alert) => `${alert.name}: ${alert.kind}`), error: messageOf(error) });
  }
}

// ─────────────────────────────── O backup ───────────────────────────────

let backupDue = new Date(Date.now() + BACKUP_FIRST_DELAY_MS);
let backupRunning: Promise<boolean> | null = null;
let backupOffLogged = false;

/** Um backup agora. `true`: subiu. Nunca lança: o erro vai para o log. */
async function backupOnce(): Promise<boolean> {
  const storage = backupStorage();
  const databaseUrl = process.env['DATABASE_URL'];
  if (storage === undefined || databaseUrl === undefined) {
    if (!backupOffLogged) log('warn', 'database backup is off: the R2 bucket (S3_*) or DATABASE_URL is not set');
    backupOffLogged = true;
    return false;
  }
  try {
    const result = await runBackup({ storage, databaseUrl, now: new Date(), ...(process.env['PG_DUMP_BIN'] === undefined ? {} : { pgDump: process.env['PG_DUMP_BIN'] }) });
    log('info', 'database backup uploaded', { key: result.key, bytes: result.bytes, seconds: result.seconds });
    return true;
  } catch (error) {
    log('error', 'database backup failed', { error: messageOf(error) });
    return false;
  }
}

/** Na hora, dispara o backup ao lado do laço (sem segurar a fila). */
function maybeBackup(): void {
  if (backupRunning !== null || Date.now() < backupDue.getTime()) return;
  backupRunning = backupOnce().then((ok) => {
    backupDue = nextBackupAt(new Date(), ok);
    backupRunning = null;
    return ok;
  });
}

/**
 * As receitas de `recipes/` no banco (21/12/2026, `src/lib/recipes/store.ts`): a versão nova de um arquivo
 * entra; nada muda no que já existe. Falhar aqui não derruba o worker: os jobs seguem com o que já está no
 * banco, e o agente usa a receita embutida quando a tarefa vem sem texto.
 */
async function syncRecipes(): Promise<void> {
  try {
    const out = await syncBuiltInRecipes(db, await readRecipeFiles(join(process.cwd(), 'recipes')));
    if (out.added.length > 0) log('info', 'recipes added', { added: out.added });
    if (out.rejected.length > 0) log('error', 'recipes rejected', { rejected: out.rejected });
  } catch (error) {
    log('error', 'could not sync the recipes', { error: messageOf(error) });
  }
}

async function main(): Promise<void> {
  if (process.argv.includes('--backup-now')) {
    const ok = await backupOnce();
    await db.$disconnect();
    process.exit(ok ? 0 : 1);
  }
  log('info', 'worker up', { workerId: WORKER_ID, tickMs: TICK_MS, firstBackupAt: backupDue.toISOString() });
  await syncRecipes();
  deliveries = startDeliveryLoop({ db, workerId: WORKER_ID, log });
  while (!stopping) {
    try {
      await tick();
    } catch (error) {
      // Erro da própria fila (banco fora do ar): espera a próxima volta, sem derrubar o processo.
      log('error', 'queue error', { error: messageOf(error) });
    }
    maybeBackup();
    if (!stopping) await sleep(TICK_MS);
  }
  // A entrega em curso para e volta para a fila; um backup no meio termina antes de sair (o
  // `stop_grace_period` do compose dá 30 s).
  await deliveries?.stop();
  if (backupRunning !== null) await backupRunning;
  await db.$disconnect();
  log('info', 'worker down');
}

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    log('info', `got ${signal}, stopping after the current round`);
    stopping = true;
    wake?.();
  });
}

void main();
