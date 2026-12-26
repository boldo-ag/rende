/**
 * OS TEMPOS DE CADA FRAME, lidos do log do `Commandline` (0.8.0) — para VER onde vai a fase de CPU
 * fora do Redshift (~34 s por frame na VM 4×, ~23 s na torre).
 *
 * AS LINHAS (C4D 2026.4 + Redshift, conferidas num log `Debug` deste Mac em 13/10/2026):
 *
 *   Rendering frame 1 at <Tue Oct 13 12:39:23 2026>        o C4D começou o frame (a hora dele, em s)
 *   Redshift Debug: Status: Frame 1: Update Start           o Redshift começou a extrair a cena (Debug)
 *   Redshift Info: Rendering frame 1...                     o Redshift começou a renderizar (Info)
 *   Redshift Info: Rendering time: 3.1s (2 device(s) used)  o render do Redshift (Info; passando de 1 min,
 *                                                           `7m:21s`, e de 1 h, `1h:02m:03s`)
 *   Redshift Debug: Summary: Profile: Update:00:00.006 (…) Render:00:03.108 (…) Output:00:00.022 Total:00:03.137
 *                                                           extrair, renderizar, gravar os AOVs com
 *                                                           arquivo próprio (o Cryptomatte), em ms (Debug)
 *   Rendering successful: 5.669 sec.                        o C4D acabou o bloco (do 1º frame ao fim)
 *
 * O FRAME, em pedaços: o C4D ANTES do Redshift (avaliar a cena: animação, geradores) — do "Rendering
 * frame N" ao Redshift começar —, o Redshift (extrair, renderizar, gravar os AOVs próprios) e o C4D
 * DEPOIS dele (gravar a imagem principal e o multipass) — do fim do Redshift ao frame seguinte. O
 * antes e o depois saem da HORA DE CHEGADA das linhas no agente (ms). Com o log `Info`, o "antes" já
 * inclui a extração do Redshift e o "depois", a gravação dos AOVs próprios (as linhas `Debug` não
 * vêm para separar).
 *
 * O STDOUT EM BLOCOS (a torre, Windows): as linhas chegam juntas, e a hora de chegada não vale. O
 * agente confere: o C4D escreve a hora dele no começo de cada frame (com segundos), e quando a
 * duração pela chegada se afasta mais de 1,5 s da duração pela hora do C4D, o frame é medido pela
 * hora do C4D, e o antes e o depois ficam de fora (`null`). Os números do próprio Redshift (o
 * "Rendering time" e o "Profile") não dependem da chegada e valem sempre.
 *
 * O frame que não terminou (o C4D morreu ou cedeu no meio dele) fica de fora.
 *
 * A LINHA REPETIDA (o Linux, 15/10/2026, na CLOUD-01): o C4D escreve o "Rendering frame N at <…>"
 * duas vezes por frame, no mesmo segundo (uma delas com "Rendering Phase: Setup" grudado no fim). A
 * segunda é do mesmo frame e não fecha nada; antes, ela fechava a primeira com 0 s, e o frame ia para o
 * painel com "0 s".
 */

import type { FrameTiming, TaskTimings } from '../src/lib/agent/protocol';

import { redshiftVersionOf } from './redshift-version';

const FRAME_START = /^Rendering frame (-?\d+) at <([^>]*)>/u;
const RS_UPDATE_START = /^Redshift Debug: Status: Frame (-?\d+): Update Start\b/u;
const RS_RENDER_START = /^Redshift Info: Rendering frame (-?\d+)\.\.\./u;
const RS_RENDER_TIME = /^Redshift Info: Rendering time: ((?:\d+h:)?(?:\d+m:)?[\d.]+s)\b/u;
const RS_PROFILE = /^Redshift Debug: Summary: Profile: Update:(\S+)\s.*\bRender:(\S+)\s.*\bOutput:(\S+)\s+Total:(\S+)/u;
const SUCCESS = /^Rendering successful: ([\d.]+) sec/u;

/** Quanto a duração pela chegada pode se afastar da duração pela hora do C4D (que tem segundos). */
const BUFFERED_MS = 1500;

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** A hora do C4D (`Tue Oct 13 12:39:23 2026`, hora local) em ms, ou `null`. */
export function parseC4dStamp(text: string): number | null {
  const match = /^\w{3}\s+(\w{3})\s+(\d{1,2})\s+(\d{1,2}):(\d{2}):(\d{2})\s+(\d{4})$/u.exec(text.trim());
  if (match === null) return null;
  const month = MONTHS.indexOf((match[1] ?? '').toLowerCase());
  if (month < 0) return null;
  const time = new Date(Number(match[6]), month, Number(match[2]), Number(match[3]), Number(match[4]), Number(match[5])).getTime();
  return Number.isFinite(time) ? time : null;
}

/** O tempo do Redshift: `3.1s` → 3.1; `7m:21s` → 441; `1h:02m:03s` → 3723; ou `null`. */
export function parseRedshiftTime(text: string): number | null {
  const match = /^(?:(\d+)h:)?(?:(\d+)m:)?([\d.]+)s$/u.exec(text.trim());
  if (match === null) return null;
  const seconds = Number(match[1] ?? 0) * 3600 + Number(match[2] ?? 0) * 60 + Number(match[3]);
  return Number.isFinite(seconds) ? seconds : null;
}

/** `00:03.108` → 3.108; `01:02:03.5` → 3723.5; ou `null`. */
export function parseClock(text: string): number | null {
  const parts = text.split(':');
  if (parts.length === 0 || parts.length > 3 || parts.some((part) => !/^\d+(\.\d+)?$/u.test(part))) return null;
  return parts.reduce((total, part) => total * 60 + Number(part), 0);
}

interface Marks {
  readonly frame: number;
  /** A chegada do "Rendering frame N" (ms, no agente). */
  readonly startAt: number;
  /** A hora do C4D nessa linha (ms), ou `null`. */
  readonly stamp: number | null;
  rsStartAt: number | null;
  rsEndAt: number | null;
  renderSeconds: number | null;
  profile: { readonly update: number | null; readonly render: number | null; readonly output: number | null } | null;
  endAt: number | null;
  /** A hora do C4D no fim (a do frame seguinte, ou a do fim do bloco), ou `null`. */
  endStamp: number | null;
  /** Terminou: o seguinte começou, ou o bloco acabou. `false`: o C4D parou no meio dele. */
  finished: boolean;
}

const round = (value: number | null): number | null => (value === null || !Number.isFinite(value) ? null : Math.max(0, Math.round(value * 100) / 100));

/**
 * O relógio de uma tarefa: recebe cada linha do log na hora em que ela chega (`line`) e, no fim,
 * devolve os tempos (`timings`).
 */
export class FrameTimer {
  private readonly frames: Marks[] = [];
  private current: Marks | null = null;
  /** A versão do Redshift que o console escreveu ao abrir (13/11/2026). */
  private redshiftVersion: string | null = null;

  /**
   * @param startedAt quando o `Commandline` foi lançado (ms).
   * @param redshiftLog o `-redshift-log-console` da tarefa (`Info`, `Debug`).
   * @param recipe as linhas de começo e fim do frame de uma receita de comando (o Blender, etapa 5): no lugar
   *   das do C4D. O frame vai do `frame_started` (o número novo) ao `frame_done`, sem as partes do Redshift.
   */
  constructor(
    private readonly startedAt: number,
    private readonly redshiftLog: string,
    private readonly recipe: { readonly frameStarted: RegExp | null; readonly frameDone: RegExp } | null = null,
  ) {}

  line(raw: string, at: number = Date.now()): void {
    const line = raw.trim();
    if (this.recipe !== null) {
      this.recipeLine(line, at);
      return;
    }
    this.redshiftVersion ??= redshiftVersionOf(line);
    const start = FRAME_START.exec(line);
    if (start !== null) {
      // O mesmo frame de novo (a linha repetida do Linux): não é um frame novo.
      if (this.current !== null && this.current.frame === Number(start[1])) return;
      const stamp = parseC4dStamp(start[2] ?? '');
      this.close(at, stamp);
      this.current = { frame: Number(start[1]), startAt: at, stamp, rsStartAt: null, rsEndAt: null, renderSeconds: null, profile: null, endAt: null, endStamp: null, finished: false };
      this.frames.push(this.current);
      return;
    }
    const success = SUCCESS.exec(line);
    if (success !== null) {
      const first = this.frames[0]?.stamp ?? null;
      this.close(at, first === null ? null : first + Number(success[1]) * 1000);
      return;
    }
    const current = this.current;
    if (current === null) return;
    const update = RS_UPDATE_START.exec(line) ?? RS_RENDER_START.exec(line);
    if (update !== null) {
      if (Number(update[1]) === current.frame) current.rsStartAt ??= at;
      return;
    }
    const time = RS_RENDER_TIME.exec(line);
    if (time !== null) {
      current.renderSeconds = parseRedshiftTime(time[1] ?? '');
      current.rsEndAt = at;
      return;
    }
    const profile = RS_PROFILE.exec(line);
    if (profile !== null) {
      current.profile = { update: parseClock(profile[1] ?? ''), render: parseClock(profile[2] ?? ''), output: parseClock(profile[3] ?? '') };
      current.rsEndAt = at;
    }
  }

  /** A linha de uma receita de comando: o número novo do `frame_started` abre o frame; o `frame_done` fecha. */
  private recipeLine(line: string, at: number): void {
    const rules = this.recipe;
    if (rules === null) return;
    const start = rules.frameStarted?.exec(line) ?? null;
    if (start !== null) {
      const frame = Number(start[1]);
      if (this.current?.frame === frame) return;
      // Um frame que já fechou pelo `frame_done` não abre de novo (o Blender escreve o `Fra:N` até o fim).
      if (this.frames.at(-1)?.frame === frame && this.current === null) return;
      this.close(at, null);
      this.current = { frame, startAt: at, stamp: null, rsStartAt: null, rsEndAt: null, renderSeconds: null, profile: null, endAt: null, endStamp: null, finished: false };
      this.frames.push(this.current);
      return;
    }
    if (rules.frameDone.test(line)) this.close(at, null);
  }

  private close(at: number, endStamp: number | null): void {
    const current = this.current;
    if (current === null) return;
    current.endAt = at;
    current.endStamp = endStamp;
    current.finished = true;
    this.current = null;
  }

  /**
   * O tempo de UM frame que já terminou (marco 8: vai junto com o frame ao vivo), ou `null` — ele ainda
   * não terminou no log (o frame que terminou pelos arquivos parados: o `complete` traz o tempo depois).
   */
  frameTiming(frame: number): FrameTiming | null {
    return this.timings().frames.find((timing) => timing.frame === frame) ?? null;
  }

  /** Os tempos da tarefa: os frames que terminaram, e a abertura do C4D e da cena. */
  timings(): TaskTimings {
    const done = this.frames.filter((marks) => marks.finished && marks.endAt !== null);
    const stampWall = (marks: Marks): number | null => (marks.stamp === null || marks.endStamp === null ? null : marks.endStamp - marks.stamp);
    // O stdout chegou em blocos? A duração pela chegada não bate com a hora do próprio C4D.
    const buffered = done.some((marks) => {
      const wall = stampWall(marks);
      return wall !== null && Math.abs((marks.endAt as number) - marks.startAt - wall) > BUFFERED_MS;
    });
    const frames = done.map((marks): FrameTiming => {
      const endAt = marks.endAt as number;
      const wall = buffered ? stampWall(marks) : endAt - marks.startAt;
      return {
        frame: marks.frame,
        seconds: round(wall === null ? null : wall / 1000),
        redshiftSeconds: round(marks.profile?.render ?? marks.renderSeconds),
        extractSeconds: round(marks.profile?.update ?? null),
        aovSeconds: round(marks.profile?.output ?? null),
        beforeSeconds: buffered || marks.rsStartAt === null ? null : round((marks.rsStartAt - marks.startAt) / 1000),
        afterSeconds: buffered || marks.rsEndAt === null ? null : round((endAt - marks.rsEndAt) / 1000),
      };
    });
    const first = this.frames[0];
    const opened = first === undefined ? null : buffered ? (first.stamp === null ? null : first.stamp - this.startedAt) : first.startAt - this.startedAt;
    return { redshiftLog: this.redshiftLog, startupSeconds: round(opened === null ? null : opened / 1000), frames, ...(this.redshiftVersion === null ? {} : { redshiftVersion: this.redshiftVersion }) };
  }
}

// ─────────────────────────────── O resumo ───────────────────────────────

function mean(values: readonly (number | null)[]): number | null {
  const known = values.filter((value): value is number => value !== null);
  return known.length === 0 ? null : known.reduce((sum, value) => sum + value, 0) / known.length;
}

const s = (value: number | null): string => (value === null ? '?' : `${Math.round(value * 10) / 10} s`);

/** A média de cada pedaço do frame (`null` quando nenhum frame disse). */
export interface TimingAverages {
  readonly frames: number;
  readonly seconds: number | null;
  readonly redshift: number | null;
  /** O frame menos o render do Redshift: a fase fora do Redshift. */
  readonly outside: number | null;
  readonly before: number | null;
  readonly extract: number | null;
  readonly aov: number | null;
  readonly after: number | null;
}

export function averageTimings(timings: TaskTimings): TimingAverages {
  const frames = timings.frames;
  return {
    frames: frames.length,
    seconds: mean(frames.map((frame) => frame.seconds)),
    redshift: mean(frames.map((frame) => frame.redshiftSeconds)),
    outside: mean(frames.map((frame) => (frame.seconds === null || frame.redshiftSeconds === null ? null : Math.max(0, frame.seconds - frame.redshiftSeconds)))),
    before: mean(frames.map((frame) => frame.beforeSeconds)),
    extract: mean(frames.map((frame) => frame.extractSeconds)),
    aov: mean(frames.map((frame) => frame.aovSeconds)),
    after: mean(frames.map((frame) => frame.afterSeconds)),
  };
}

/**
 * O resumo para o log do agente (inglês): `timing (Redshift log Debug): opening 4.8 s; 3 frames, 1.9 s
 * per frame = Redshift 1.8 s + outside Redshift 0.1 s (Cinema 4D before Redshift 0 s, Redshift scene
 * extraction 0 s, Redshift AOV writing 0 s, Cinema 4D after Redshift 0 s)`. `null`: nenhum frame.
 */
export function describeTimings(timings: TaskTimings): string | null {
  const avg = averageTimings(timings);
  if (avg.frames === 0) return null;
  // Sem o Redshift (uma receita de comando, o Blender): só a abertura e o tempo do frame.
  if (avg.redshift === null && avg.before === null && avg.after === null) {
    return `timing: opening ${s(timings.startupSeconds)}; ${avg.frames} frame${avg.frames === 1 ? '' : 's'}, ${s(avg.seconds)} per frame`;
  }
  const parts = [
    avg.before === null ? null : `Cinema 4D before Redshift ${s(avg.before)}`,
    avg.extract === null ? null : `Redshift scene extraction ${s(avg.extract)}`,
    avg.aov === null ? null : `Redshift AOV writing ${s(avg.aov)}`,
    avg.after === null ? null : `Cinema 4D after Redshift ${s(avg.after)}`,
  ].filter((part): part is string => part !== null);
  return (
    `timing (Redshift log ${timings.redshiftLog}): opening ${s(timings.startupSeconds)}; ${avg.frames} frame${avg.frames === 1 ? '' : 's'}, ${s(avg.seconds)} per frame` +
    ` = Redshift ${s(avg.redshift)} + outside Redshift ${s(avg.outside)}${parts.length === 0 ? '' : ` (${parts.join(', ')})`}`
  );
}

/** Uma linha por frame, para o fim do log da tarefa. */
export function timingLines(timings: TaskTimings): string[] {
  return timings.frames.map((frame) => {
    const outside = frame.seconds === null || frame.redshiftSeconds === null ? null : Math.max(0, frame.seconds - frame.redshiftSeconds);
    const parts = [
      frame.beforeSeconds === null ? null : `before ${s(frame.beforeSeconds)}`,
      frame.extractSeconds === null ? null : `extraction ${s(frame.extractSeconds)}`,
      frame.aovSeconds === null ? null : `AOV writing ${s(frame.aovSeconds)}`,
      frame.afterSeconds === null ? null : `after ${s(frame.afterSeconds)}`,
    ].filter((part): part is string => part !== null);
    if (frame.redshiftSeconds === null && parts.length === 0) return `frame ${frame.frame}: ${s(frame.seconds)}`;
    return `frame ${frame.frame}: ${s(frame.seconds)} = Redshift ${s(frame.redshiftSeconds)} + outside ${s(outside)}${parts.length === 0 ? '' : ` (${parts.join(', ')})`}`;
  });
}
