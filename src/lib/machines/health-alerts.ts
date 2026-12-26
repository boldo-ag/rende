/**
 * OS ALERTAS DA MÁQUINA (marco 9) — além do "máquina caiu" (`down-alert.ts`), o worker confere uma vez
 * por minuto o estado que cada torre da empresa manda (`/api/agent/status`) e as últimas tentativas dela,
 * e manda UM email com tudo o que achou para `ALERT_EMAILS`:
 *
 *   - DISCO quase cheio: menos de `DISK_LOW_BYTES` livres na pasta de trabalho do agente (o C: da
 *     TOWER-02 encheu em 14/10, e o job #9 falhou);
 *   - PLACA quente: alguma GPU a `GPU_HOT_C` ou mais;
 *   - FALHAS seguidas: as últimas `FAILS_IN_A_ROW` tentativas de render da máquina falharam;
 *   - SEM LICENÇA (15/12/2026): a última tarefa da máquina voltou para a fila porque o C4D estava sem a
 *     licença da Maxon (`no-license`). O agente já tentou pegar uma licença livre e parou de pedir tarefa.
 *
 * UMA VEZ POR SITUAÇÃO: cada alerta marca a máquina (`diskAlertedAt`, `hotAlertedAt`, `failAlertedAt`)
 * e só avisa de novo depois de ela sair da situação — o disco acima de `DISK_OK_BYTES`, as placas abaixo
 * de `GPU_OK_C`, uma tentativa que terminou bem. O estado tem que ser recente (`FRESH_MS`): a máquina
 * calada é assunto do "máquina caiu". Só torre da empresa (sem locador) ligada no painel, como o "máquina caiu".
 *
 * A marca é gravada DEPOIS do envio: se o SMTP falhar, a próxima volta tenta de novo.
 */

import { MachineTelemetry } from '@/lib/agent/protocol';
import type { Ctx } from '@/lib/ctx';
import type { Prisma } from '@/lib/db/types';
import type { OutgoingMail } from '@/lib/notify/mailer';

const GIB = 1024 ** 3;
export const DISK_LOW_BYTES = 30 * GIB;
export const DISK_OK_BYTES = 50 * GIB;
export const GPU_HOT_C = 85;
export const GPU_OK_C = 80;
export const FAILS_IN_A_ROW = 3;
/** O estado mais velho que isso não decide nada (a máquina parou de mandar). */
export const FRESH_MS = 5 * 60_000;

export type HealthAlertKind = 'disk' | 'hot' | 'failures' | 'license';

const FIELD: Readonly<Record<HealthAlertKind, 'diskAlertedAt' | 'hotAlertedAt' | 'failAlertedAt' | 'licenseAlertedAt'>> = {
  disk: 'diskAlertedAt',
  hot: 'hotAlertedAt',
  failures: 'failAlertedAt',
  license: 'licenseAlertedAt',
};

export interface HealthAlert {
  readonly machineId: string;
  readonly name: string;
  readonly kind: HealthAlertKind;
  /** `12.4 GB free`, `GPU 1 at 87 °C`, `3 failed in a row: No progress in 120 minutes (…)`. */
  readonly detail: string;
}

export interface HealthCheck {
  readonly alerts: readonly HealthAlert[];
  /** As marcas que caem: a máquina saiu da situação. */
  readonly rearm: readonly { readonly machineId: string; readonly kind: HealthAlertKind }[];
}

const gb = (bytes: number): string => `${(bytes / GIB).toFixed(1)} GB`;

/** Uma torre como a conferência lê (as marcas de email à parte). */
export interface HealthInput {
  readonly telemetry: unknown;
  readonly telemetryAt: Date | null;
  readonly attempts: readonly { readonly outcome: string; readonly error: string | null }[];
}

/**
 * A situação da torre AGORA, sem olhar se o email já saiu (os alertas do sininho, marco 12, usam o mesmo): o
 * detalhe de cada problema, ou `null`. `ok`: o que já saiu da situação (com folga), para rearmar o email.
 */
export function healthSituation(machine: HealthInput, now: Date): { readonly disk: string | null; readonly hot: string | null; readonly failures: string | null; readonly ok: ReadonlySet<HealthAlertKind> } {
  const ok = new Set<HealthAlertKind>();
  let disk: string | null = null;
  let hot: string | null = null;
  const fresh = machine.telemetryAt !== null && now.getTime() - machine.telemetryAt.getTime() <= FRESH_MS;
  const telemetry = fresh ? MachineTelemetry.safeParse(machine.telemetry) : null;
  if (telemetry?.success === true) {
    const free = telemetry.data.disk.freeBytes;
    if (free !== null && free < DISK_LOW_BYTES) disk = `${gb(free)} free on ${telemetry.data.disk.path}`;
    else if (free !== null && free > DISK_OK_BYTES) ok.add('disk');
    const temps = telemetry.data.gpus.filter((gpu) => gpu.tempC !== null);
    const hottest = temps.reduce<(typeof temps)[number] | null>((worst, gpu) => (worst === null || (gpu.tempC ?? 0) > (worst.tempC ?? 0) ? gpu : worst), null);
    if (hottest !== null && (hottest.tempC ?? 0) >= GPU_HOT_C) hot = `GPU ${hottest.index} (${hottest.name}) at ${hottest.tempC} °C`;
    else if (hottest !== null && (hottest.tempC ?? 0) < GPU_OK_C) ok.add('hot');
  }
  const last = machine.attempts;
  const failures = last.length === FAILS_IN_A_ROW && last.every((attempt) => attempt.outcome === 'FAILED') ? `the last ${FAILS_IN_A_ROW} renders failed; the latest: ${last[0]?.error ?? 'no message'}` : null;
  if (last[0]?.outcome === 'DONE') ok.add('failures');
  return { disk, hot, failures, ok };
}

/** As tentativas que a conferência lê: as últimas de render que acabaram. */
export const HEALTH_ATTEMPTS = { where: { slot: 'RENDER', outcome: { in: ['DONE', 'FAILED'] } }, orderBy: { startedAt: 'desc' }, take: FAILS_IN_A_ROW, select: { outcome: true, error: true } } satisfies Prisma.TaskAttemptFindManyArgs;

/** O que avisar e o que rearmar, de todas as torres da empresa. */
export async function checkMachineHealth(ctx: Ctx): Promise<HealthCheck> {
  const machines = await ctx.db.machine.findMany({
    where: { kind: 'TOWER', enabled: true, ownerId: null, removedAt: null },
    orderBy: { name: 'asc' },
    select: {
      id: true,
      name: true,
      telemetry: true,
      telemetryAt: true,
      diskAlertedAt: true,
      hotAlertedAt: true,
      failAlertedAt: true,
      licenseAlertedAt: true,
      attempts: HEALTH_ATTEMPTS,
    },
  });
  const alerts: HealthAlert[] = [];
  const rearm: { machineId: string; kind: HealthAlertKind }[] = [];
  for (const machine of machines) {
    const now = healthSituation(machine, ctx.now);
    const marks: Readonly<Record<'disk' | 'hot' | 'failures', Date | null>> = { disk: machine.diskAlertedAt, hot: machine.hotAlertedAt, failures: machine.failAlertedAt };
    for (const kind of ['disk', 'hot', 'failures'] as const) {
      const detail = now[kind];
      if (detail !== null && marks[kind] === null) alerts.push({ machineId: machine.id, name: machine.name, kind, detail });
      else if (detail === null && now.ok.has(kind) && marks[kind] !== null) rearm.push({ machineId: machine.id, kind });
    }
    // Sem licença (15/12/2026): a última tarefa que acabou, de qualquer tipo.
    const last = await ctx.db.taskAttempt.findFirst({ where: { machineId: machine.id, outcome: { not: 'RUNNING' } }, orderBy: { startedAt: 'desc' }, select: { outcome: true, lostCause: true, error: true } });
    if (last?.outcome === 'LOST' && last.lostCause === 'no-license' && machine.licenseAlertedAt === null) {
      alerts.push({ machineId: machine.id, name: machine.name, kind: 'license', detail: `Cinema 4D says: ${last.error ?? 'Invalid License'}` });
    } else if (last?.outcome === 'DONE' && machine.licenseAlertedAt !== null) rearm.push({ machineId: machine.id, kind: 'license' });
  }
  return { alerts, rearm };
}

/** Grava os alertas mandados. */
export async function markHealthAlerted(ctx: Ctx, alerts: readonly HealthAlert[]): Promise<void> {
  for (const alert of alerts) await ctx.db.machine.update({ where: { id: alert.machineId }, data: { [FIELD[alert.kind]]: ctx.now } });
}

/** Rearma: a máquina saiu da situação, e a próxima vez avisa de novo. */
export async function rearmHealthAlerts(ctx: Ctx, rearm: HealthCheck['rearm']): Promise<void> {
  for (const item of rearm) await ctx.db.machine.update({ where: { id: item.machineId }, data: { [FIELD[item.kind]]: null } });
}

const TITLE: Readonly<Record<HealthAlertKind, string>> = {
  disk: 'disk almost full',
  hot: 'GPU too hot',
  failures: 'renders failing',
  license: 'no Maxon license',
};

const ADVICE: Readonly<Record<HealthAlertKind, string>> = {
  disk: 'Use "Clean cache" on the machine page, or free space on that disk. A scene that does not fit goes to another machine.',
  hot: 'Check the fans and the airflow around the tower. Redshift keeps rendering, but heat slows the GPU down.',
  failures: 'Open the machine page to see the errors and the agent log. Restarting the machine often helps.',
  license:
    'The machine gave its task back without a failure and could not get a free license from the Maxon account. Free one, or use Transfer in the Maxon portal (my.maxon.net) to this machine. The agent tries again every 10 minutes by itself.',
};

function escapeHtml(text: string): string {
  return text.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/"/gu, '&quot;');
}

/** O email, em inglês como o resto do Rende. `appUrl`: o endereço do painel (`AUTH_URL`). */
export function healthAlertMail(alerts: readonly HealthAlert[], to: readonly string[], appUrl: string): OutgoingMail {
  const base = appUrl.replace(/\/+$/u, '');
  const one = alerts.length === 1 ? alerts[0] : undefined;
  const subject = one === undefined ? `Rende: ${alerts.length} machine alerts` : `Rende: ${one.name}, ${TITLE[one.kind]}`;
  const blocks = alerts.map((alert) => ({ head: `${alert.name}: ${TITLE[alert.kind]}`, detail: alert.detail, advice: ADVICE[alert.kind], url: `${base}/machines/${encodeURIComponent(alert.name)}` }));
  const text = blocks.map((block) => [block.head, block.detail, block.advice, block.url].join('\n')).join('\n\n');
  const html = blocks
    .map(
      (block) =>
        `<p style="margin:0 0 4px"><strong>${escapeHtml(block.head)}</strong></p><p style="margin:0 0 4px">${escapeHtml(block.detail)}</p><p style="margin:0 0 4px;color:#555">${escapeHtml(block.advice)}</p><p style="margin:0 0 16px"><a href="${escapeHtml(block.url)}">Open ${escapeHtml(block.head.slice(0, block.head.indexOf(':')))} in Rende</a></p>`,
    )
    .join('\n');
  return { to, subject, text, html };
}
