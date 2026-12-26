/**
 * AS REGRAS DO FORMULÁRIO DO RASCUNHO ("Render") — puras: o navegador as usa para ligar e desligar
 * o botão enquanto a pessoa digita, e o servidor (`draft.ts`) as confere de novo quando o clique
 * chega. A especificação é a do marco 4 (notas internas, "O formulário"):
 *
 *   - nome (vem do arquivo), frames "da cena" por padrão ou digitados (`parseFrames`), take (da lista
 *     do probe), frames por tarefa (10), prioridade (o teto do papel: artista até 75) e prazo;
 *   - DUAS ETAPAS, como outra farm (14/10/2026): subir a cena começa a análise (o probe) sozinha, e só
 *     depois dela o "Render" vale — nos dois modos. Antes, os frames "da cena" podiam sair antes da
 *     leitura, e o job #11 saiu com um frame só sem ninguém ver;
 *   - a QUANTIDADE de frames fica sempre à vista (`framesPlan`): embaixo dos frames e no próprio botão
 *     ("Render 331 frames");
 *   - textura faltando em material padrão do C4D e em uso BLOQUEIA ("Fix it in the scene and upload
 *     again"); em material do Redshift, só aviso;
 *   - o probe que falhou de vez também bloqueia: a cena não abre;
 *   - o Frame Range da cena em "Current Frame" é AVISO, não bloqueio: sai um frame só (o da régua do
 *     tempo quando a cena foi salva), e às vezes é isso mesmo que se quer.
 *
 * As frases são lidas por gente: ficam em INGLÊS.
 */

import { isRendeError } from '@/lib/errors';
import { parseFrames } from '@/lib/frames';

import { DEFAULT_CHUNK_SIZE, planRenderTasks } from './tasks';

/** Como vai o probe do rascunho. */
export type ProbeState = 'waiting' | 'reading' | 'done' | 'failed';

/** Os frames da cena (o padrão) ou os que a pessoa digitou. */
export type FramesMode = 'scene' | 'custom';

/** O que o formulário tem, como a pessoa digitou (texto, antes de virar número). */
export interface DraftForm {
  readonly name: string;
  readonly framesMode: FramesMode;
  readonly frames: string;
  readonly priority: string;
  /** Para quem (marco 7): só conta quando o dono escolhe (`billingChoice: 'choose'`). Nulo: ainda não escolheu. */
  readonly billing?: 'COMPANY' | 'PERSONAL' | null;
}

/** O que o formulário sabe do job: subiu? o probe? a cena bloqueia? até onde vai a prioridade? */
export interface DraftState {
  readonly uploaded: boolean;
  readonly probe: ProbeState;
  /** A frase do bloqueio (textura faltando em material padrão em uso), ou `null`. */
  readonly blocked: string | null;
  readonly priorityCeiling: number;
  /** Marco 7: o dono do job escolhe para quem ele é (tem máquina alugada para a empresa). */
  readonly mustChooseBilling?: boolean;
}

/** A frase de quando a análise ainda não acabou: os frames vêm dela. */
export const WAIT_FOR_ANALYSIS = 'Wait for the scene analysis: the frames come from it.';

/**
 * O aviso da cena com o Frame Range em "Current Frame": com os frames "da cena", sai um frame só (o da
 * régua). Não bloqueia: às vezes é isso mesmo.
 */
export function currentFrameWarning(frame: number): string {
  return `The scene's Frame Range is set to Current Frame, so only frame ${frame} renders. To render more, choose Custom and type the frames, or set Frame Range to All Frames in the scene and upload it again.`;
}

/** `1 frame`, `331 frames`. */
export function frameCountLabel(count: number): string {
  return `${count} frame${count === 1 ? '' : 's'}`;
}

/** A faixa com a quantidade (`0-330 · 331 frames`); a faixa que não se lê volta como veio. */
export function framesWithCount(label: string): string {
  try {
    return `${label} · ${frameCountLabel(parseFrames(label).length)}`;
  } catch {
    return label;
  }
}

/** Quantos frames o "Render" manda, e a linha embaixo dos frames: a conta, o erro do que foi digitado ou a espera. */
export interface FramesPlan {
  readonly count: number | null;
  readonly note: string;
}

/** `sceneFrames`: a faixa da cena para o take escolhido (`0-330`), ou `null` antes da análise. */
export function framesPlan(form: Pick<DraftForm, 'framesMode' | 'frames'>, sceneFrames: string | null): FramesPlan {
  if (form.framesMode === 'custom') {
    if (form.frames.trim() === '') return { count: null, note: 'Type the frames, like 1-100 or 1-50x2.' };
    try {
      const count = parseFrames(form.frames).length;
      return { count, note: frameCountLabel(count) };
    } catch (error) {
      return { count: null, note: isRendeError(error) ? error.message : 'These frames are not valid.' };
    }
  }
  if (sceneFrames === null) return { count: null, note: 'Scene frames: after the analysis.' };
  try {
    const count = parseFrames(sceneFrames).length;
    return { count, note: `Scene frames: ${sceneFrames} · ${frameCountLabel(count)}` };
  } catch {
    return { count: null, note: `Scene frames: ${sceneFrames}` };
  }
}

/** Vários takes (22/10/2026): a conta de todos, e quantos jobs nascem (um por take). */
export interface TakesPlan extends FramesPlan {
  readonly jobs: number;
}

/**
 * A conta com os takes marcados: um take só é a conta de sempre (`framesPlan`); com dois ou mais, os frames de
 * cada take somados (ou os digitados, uma vez por take), e um job por take.
 */
export function takesPlan(form: Pick<DraftForm, 'framesMode' | 'frames'>, takes: readonly { readonly name: string; readonly frames: string | null }[], sceneFrames: string | null): TakesPlan {
  if (takes.length <= 1) return { ...framesPlan(form, takes[0]?.frames ?? sceneFrames), jobs: 1 };
  const each = takes.map((take) => framesPlan(form, take.frames));
  if (each.some((plan) => plan.count === null)) return { count: null, note: each.find((plan) => plan.count === null)?.note ?? '', jobs: takes.length };
  const count = each.reduce((sum, plan) => sum + (plan.count ?? 0), 0);
  const detail = form.framesMode === 'custom' ? `${frameCountLabel(each[0]?.count ?? 0)} per take` : takes.map((take) => `${take.name} ${take.frames ?? ''}`.trim()).join(' · ');
  return { count, note: `${detail} · ${frameCountLabel(count)} in ${takes.length} jobs, one per take`, jobs: takes.length };
}

/** Como os frames do "Render again" são digitados: o primeiro e o último ("Range") ou a lista ("List"). */
export type FramesInput = 'range' | 'list';

/** A faixa simples de uma lista (de um em um, sem buraco): `230-350` → 230 e 350; `null` quando não é. */
export function simpleRange(frames: string): { readonly first: number; readonly last: number } | null {
  try {
    const list = parseFrames(frames);
    const first = list[0];
    const last = list[list.length - 1];
    if (first === undefined || last === undefined) return null;
    return list.every((frame, i) => frame === first + i) ? { first, last } : null;
  } catch {
    return null;
  }
}

/** O texto dos dois campos: `230-350`, ou `260` (um frame só); vazio quando falta um deles. */
export function rangeText(first: string, last: string): string {
  const a = first.trim();
  const b = last.trim();
  if (a === '' || b === '') return '';
  return a === b ? a : `${a}-${b}`;
}

/** A conta dos dois campos ("Range"), com a frase de quem digita: falta um, ou o último vem antes. */
export function rangePlan(first: string, last: string): FramesPlan {
  const a = wholeNumber(first);
  const b = wholeNumber(last);
  if (a === null || b === null) return { count: null, note: 'Type the first and the last frame.' };
  if (b < a) return { count: null, note: 'The last frame comes before the first one.' };
  return framesPlan({ framesMode: 'custom', frames: rangeText(first, last) }, null);
}

/** O erro de uma lista de frames digitada, ou `null` quando ela vale. */
export function framesError(text: string): string | null {
  if (text.trim() === '') return 'Type the frames, like 1-100 or 1-50x2.';
  try {
    planRenderTasks(parseFrames(text), DEFAULT_CHUNK_SIZE);
    return null;
  } catch (error) {
    return isRendeError(error) ? error.message : 'These frames are not valid.';
  }
}

/** Um inteiro de um campo de texto, ou `null`. */
export function wholeNumber(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/u.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) ? value : null;
}

/**
 * Por que o "Render" ainda não vale — a primeira razão, em inglês — ou `null` quando vale. A ordem é
 * a de quem lê a tela: primeiro o que depende da cena, depois o que depende da pessoa.
 */
export function sendBlockReason(state: DraftState, form: DraftForm): string | null {
  if (!state.uploaded) return 'Wait for the upload to finish.';
  if (state.probe === 'failed') return "Couldn't read the scene. Check it opens in Cinema 4D and upload it again.";
  if (state.probe !== 'done') return WAIT_FOR_ANALYSIS;
  if (state.blocked !== null) return state.blocked;
  if (form.name.trim() === '') return 'Give the job a name.';
  const priority = wholeNumber(form.priority);
  if (priority === null || priority > 100) return 'Priority goes from 0 to 100.';
  if (priority > state.priorityCeiling) return `Your role can set priority up to ${state.priorityCeiling}.`;
  if (state.mustChooseBilling === true && (form.billing ?? null) === null) return 'Choose who this job is for.';
  if (form.framesMode === 'custom') return framesError(form.frames);
  return null;
}
