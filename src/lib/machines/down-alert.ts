/**
 * "MÁQUINA CAIU" (marco 6) — o primeiro email do Rende (o marco 9 juntou os alertas de disco, de placa
 * quente e de falhas seguidas, em `health-alerts.ts`). O worker confere uma vez por minuto
 * (`worker/index.ts`) e manda UM email com todas as que caíram juntas para `ALERT_EMAILS` (o time,
 * os outros admins).
 *
 * QUEM CONTA COMO CAÍDA: torre (`TOWER`) da empresa (sem locador, marco 7) ligada no painel ("Takes
 * jobs") que já falou com o Rende e está sem sinal há `DOWN_AFTER_MINUTES`. Os 10 min deixam passar um reinício do Windows (~4 min na
 * TOWER-01, com atualização). VM da nuvem some de propósito (o autoscaler a apaga) e Mac dorme:
 * nenhum dos dois avisa. Torre desligada no painel também não: é assim que se desliga uma de propósito
 * sem receber email.
 *
 * UMA VEZ POR QUEDA: `downAlertedAt` marca o email. Ela só entra de novo depois de voltar (um
 * `lastSeenAt` mais novo que a marca) e cair outra vez. Não tem email de "voltou".
 *
 * A marca é gravada DEPOIS do envio: se o SMTP falhar, a próxima volta tenta de novo. Com um worker
 * só, não há email duplicado.
 */

import type { Ctx } from '@/lib/ctx';
import type { OutgoingMail } from '@/lib/notify/mailer';
import { FARM_TIME_ZONE } from '@/lib/timezone';

export const DOWN_AFTER_MINUTES = 10;

export interface DownMachine {
  readonly id: string;
  readonly name: string;
  readonly lastSeenAt: Date;
}

/** As torres que caíram e ainda não avisaram, por nome. */
export async function findDownMachines(ctx: Ctx): Promise<DownMachine[]> {
  const cutoff = new Date(ctx.now.getTime() - DOWN_AFTER_MINUTES * 60_000);
  const rows = await ctx.db.machine.findMany({
    // A torre de um locador (marco 7) não avisa: ela só para de contar horas.
    where: { kind: 'TOWER', enabled: true, ownerId: null, removedAt: null, lastSeenAt: { lt: cutoff } },
    select: { id: true, name: true, lastSeenAt: true, downAlertedAt: true },
    orderBy: { name: 'asc' },
  });
  return rows.flatMap((row) =>
    row.lastSeenAt !== null && (row.downAlertedAt === null || row.downAlertedAt < row.lastSeenAt) ? [{ id: row.id, name: row.name, lastSeenAt: row.lastSeenAt }] : [],
  );
}

/** Grava o email (depois de mandar). */
export async function markDownAlerted(ctx: Ctx, machines: readonly DownMachine[]): Promise<void> {
  await ctx.db.machine.updateMany({ where: { id: { in: machines.map((machine) => machine.id) } }, data: { downAlertedAt: ctx.now } });
}

const CLOCK = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: FARM_TIME_ZONE });

/** `14 min`, `3 h`, `2 days`. */
export function silentFor(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 120) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h`;
  return `${Math.round(hours / 24)} days`;
}

function escapeHtml(text: string): string {
  return text.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/"/gu, '&quot;');
}

/** O email, em inglês como o resto do Rende. `appUrl`: o endereço do painel (`AUTH_URL`). */
export function downAlertMail(machines: readonly DownMachine[], to: readonly string[], now: Date, appUrl: string): OutgoingMail {
  const one = machines.length === 1 ? machines[0] : undefined;
  const subject = one === undefined ? `Rende: ${machines.length} machines are offline` : `Rende: ${one.name} is offline`;
  const lines = machines.map((machine) => `${machine.name}: last heard ${CLOCK.format(machine.lastSeenAt)} (${FARM_TIME_ZONE} time), ${silentFor(now.getTime() - machine.lastSeenAt.getTime())} ago.`);
  const machinesUrl = `${appUrl.replace(/\/+$/u, '')}/machines`;
  const after = [
    'Whatever was rendering there goes back to the queue by itself, and the other machines pick it up. A machine that comes back takes work again by itself.',
    'If the power went out or the machine froze, check on it. To turn a tower off on purpose without this email, switch off "Takes jobs" in Machines first.',
  ];
  const text = [...lines, '', ...after, '', machinesUrl].join('\n');
  const html = [
    ...lines.map((line) => `<p style="margin:0 0 4px"><strong>${escapeHtml(line.slice(0, line.indexOf(':')))}</strong>${escapeHtml(line.slice(line.indexOf(':')))}</p>`),
    ...after.map((line) => `<p style="margin:12px 0 0;color:#555">${escapeHtml(line)}</p>`),
    `<p style="margin:16px 0 0"><a href="${escapeHtml(machinesUrl)}">Open Machines in Rende</a></p>`,
  ].join('\n');
  return { to, subject, text, html };
}
