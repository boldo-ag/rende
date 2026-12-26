/**
 * O FUSO DA FARM (22/12/2026, etapa 8a): as datas das telas, dos emails e do zip, a meia-noite do "hoje" e o mês dos
 * relatórios. `RENDE_TIMEZONE` (`America/Sao_Paulo`, por exemplo); sem ele, o fuso do servidor. Puro.
 *
 * As contas usam a tabela de fusos do próprio Node (`Intl`), que sabe do horário de verão.
 */

function known(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** O fuso do ambiente; um nome que não existe não derruba o servidor: vale o da máquina. */
export function timeZoneFrom(env: Readonly<Record<string, string | undefined>>): string {
  const wanted = env['RENDE_TIMEZONE']?.trim() ?? '';
  return wanted !== '' && known(wanted) ? wanted : Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export const FARM_TIME_ZONE = timeZoneFrom(process.env);

const PARTS = new Map<string, Intl.DateTimeFormat>();

interface LocalDate {
  readonly year: number;
  /** 1 a 12. */
  readonly month: number;
  readonly day: number;
}

/** O relógio da parede no fuso, como se fosse UTC (ms). */
function wall(at: Date, zone: string): number {
  let format = PARTS.get(zone);
  if (format === undefined) {
    format = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    PARTS.set(zone, format);
  }
  const part = Object.fromEntries(format.formatToParts(at).map(({ type, value }) => [type, Number(value)]));
  return Date.UTC(part['year'] ?? 0, (part['month'] ?? 1) - 1, part['day'] ?? 1, part['hour'] ?? 0, part['minute'] ?? 0, part['second'] ?? 0);
}

/** O dia de um instante no fuso. */
export function localDate(at: Date, zone: string = FARM_TIME_ZONE): LocalDate {
  const local = new Date(wall(at, zone));
  return { year: local.getUTCFullYear(), month: local.getUTCMonth() + 1, day: local.getUTCDate() };
}

/** A meia-noite de um dia no fuso (o mês pode passar de 12, como no `Date.UTC`). */
export function localMidnight(year: number, month: number, day: number, zone: string = FARM_TIME_ZONE): Date {
  const wanted = Date.UTC(year, month - 1, day);
  let at = wanted;
  // Duas voltas: a segunda acerta quando o horário de verão muda entre o chute e a resposta.
  for (let round = 0; round < 2; round += 1) at = wanted - (wall(new Date(at), zone) - at);
  return new Date(at);
}

/** A meia-noite de hoje no fuso. */
export function startOfToday(now: Date, zone: string = FARM_TIME_ZONE): Date {
  const { year, month, day } = localDate(now, zone);
  return localMidnight(year, month, day, zone);
}
