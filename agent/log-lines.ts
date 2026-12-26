/**
 * AS LINHAS DO LOG DO C4D — o que cada uma quer dizer para o agente.
 *
 * FATAL: o render não vai dar certo, e esperar só gasta máquina. O agente mata o C4D na hora e
 * falha a tarefa com a própria linha. A lista é a da receita: erro ao carregar ou renderizar o documento, licença inválida,
 * "Unable to write file", "Frame rendering aborted", "Rendering was
 * internally aborted"…
 *
 * AVISO, e NÃO fatal: textura faltando — "Asset missing", "Asset Error",
 * "Could not resolve Texture", "Texture '…' Not Found". O Redshift renderiza sem ela, e o probe já
 * avisou no envio. (Cuidado: com textura faltando num material PADRÃO do C4D em uso, o próprio
 * Commandline aborta com "Rendering failed: Asset missing" — essa linha é fatal pelo "Rendering
 * failed", e o aviso que veio antes explica qual textura.)
 *
 * O resto: o começo de cada frame, o tempo do Redshift, o "Rendering successful" e o progresso (o
 * percentual do frame que roda: vai no sinal de vida e enche a barra do frame na tela, 15/10/2026).
 * Nada disso move o contador de frames: o stdout do Commandline chega em blocos (teste na torre), e
 * o progresso vem dos arquivos (`outputs.ts`).
 */

import { percentOf, REDSHIFT_RULES, type LogRules } from './recipe';
import { parseRedshiftTime } from './timings';

export type LineKind = 'fatal' | 'warning' | 'frame' | 'redshift-time' | 'success' | 'progress' | 'info';

export interface ClassifiedLine {
  readonly kind: LineKind;
  /** `frame`: o número do frame que começou. */
  readonly frame?: number;
  /** `redshift-time` e `success`: os segundos. */
  readonly seconds?: number;
  /** `progress`: o percentual do frame (o C4D às vezes passa de 100: fica em 100, como na farm antiga). */
  readonly percent?: number;
}

/**
 * DESDE A RECEITA (20/12/2026, `agent/recipe.ts`): as listas e os padrões abaixo saem de
 * `recipes/c4d-redshift.yaml`, e não mais daqui. Os nomes ficaram, para quem lê e para os testes.
 */

/** As linhas que derrubam o render (comparação exata de trecho, com maiúsculas): os `error` e os `no_license` da receita. */
export const FATAL_MARKERS: readonly string[] = REDSHIFT_RULES.fatal;

/**
 * As linhas de LICENÇA (15/12/2026): a máquina está sem a licença da Maxon, e a cena não tem culpa.
 * Uma torre sem licença falhava cada frame em 2 s e comia a fila inteira (a TOWER-02 no #670, a
 * TOWER-01 no #695 a #704). Com uma delas no erro ou no log, o agente devolve a tarefa sem contar
 * falha e para de pedir trabalho por um tempo (`license.ts`). "License needs activation" é o que o
 * `c4dpy` escreve no probe; "Invalid License", o `Commandline`. O `no_license` da receita.
 */
export const LICENSE_MARKERS: readonly string[] = REDSHIFT_RULES.noLicense;

/** O texto (o erro, o fim do log) diz que a máquina está sem licença: a primeira linha que diz, ou `null`. */
export function licenseProblem(text: string | null | undefined, rules: LogRules = REDSHIFT_RULES): string | null {
  if (text === null || text === undefined) return null;
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    if (rules.noLicense.some((marker) => line.includes(marker))) return line.replace(/<[^>]*>/gu, '').slice(0, 200);
  }
  return null;
}

/** As que só avisam: textura faltando não derruba o render. O `warning` da receita. */
export const WARNING_MARKERS: readonly string[] = REDSHIFT_RULES.warning;

/** Do adaptador `c4d`, não da receita: é um padrão, e as listas da receita são trechos de texto. */
const TEXTURE_NOT_FOUND = /Texture '.*' Not Found/u;
/** O tempo do Redshift, só para os tempos por fase (`timings.ts`). */
const REDSHIFT_TIME = /^Redshift Info: Rendering time: ((?:\d+h:)?(?:\d+m:)?[\d.]+s)\b/u;

export function classifyLine(raw: string, rules: LogRules = REDSHIFT_RULES): ClassifiedLine {
  const line = raw.trim();
  if (rules.fatal.some((marker) => line.includes(marker))) return { kind: 'fatal' };
  if (TEXTURE_NOT_FOUND.test(line) || rules.warning.some((marker) => line.includes(marker))) return { kind: 'warning' };
  const frame = rules.frameStarted?.exec(line) ?? null;
  // O Blender escreve o frame e o progresso na mesma linha (`Fra:1 … | Sample 16/128`, etapa 5): vale o progresso.
  const sameLine = frame === null ? null : (rules.progress?.exec(line) ?? null);
  if (sameLine !== null) return { kind: 'progress', percent: percentOf(sameLine) };
  if (frame !== null) return { kind: 'frame', frame: Number(frame[1]) };
  const redshift = REDSHIFT_TIME.exec(line);
  if (redshift !== null) return { kind: 'redshift-time', seconds: parseRedshiftTime(redshift[1] ?? '') ?? 0 };
  const success = rules.frameDone.exec(line);
  if (success !== null) return success[1] === undefined ? { kind: 'success' } : { kind: 'success', seconds: Number(success[1]) };
  const progress = rules.progress?.exec(line) ?? null;
  if (progress !== null) return { kind: 'progress', percent: percentOf(progress) };
  return { kind: 'info' };
}

/** As linhas que não valem o espaço do fim do log que vai para o servidor (8 KB). */
export function isNoise(raw: string, rules: LogRules = REDSHIFT_RULES): boolean {
  const line = raw.trim();
  return line === '' || (rules.progress?.test(line) ?? false);
}
