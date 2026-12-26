/**
 * O RESULTADO DO PROBE, lido do lado do servidor — puro.
 *
 * O agente manda o JSON do `c4d/probe.py` (validado por `ProbeResult`, em
 * `src/lib/agent/protocol.ts`), e ele é guardado inteiro no job. Daqui saem duas coisas:
 *
 *   - os FRAMES DA CENA, quando o job pediu "frames da cena": os do take do job; sem take, os do
 *     take atual da cena; sem takes legíveis, os do render setting ativo. Faixa ilegível ou take
 *     que não existe é `ValidationError` — o agente então falha a tarefa de probe com a frase;
 *   - o RESUMO da tela: resolução, frames da cena, takes, texturas faltando;
 *   - o FRAME ATUAL (14/10/2026): o Frame Range em "Current Frame" faz a cena renderizar um frame só,
 *     o da régua do tempo quando ela foi salva (os jobs #8 e #11 saíram assim, sem ninguém ver). Na
 *     farm de antes isso não aparecia: o Deadline punha no render os frames digitados no envio. Vira
 *     aviso na análise (`currentFrameOnly`), ao lado da quantidade de frames;
 *   - o BLOQUEIO (marco 4, probe v3): textura faltando em material PADRÃO do C4D e em uso derruba o
 *     `Commandline` ("Asset missing", o achado do marco 3), então o job não sai para a farm. Em
 *     material do Redshift, o Redshift renderiza sem ela e só avisa: fica o aviso.
 *
 * O `probe.py` escreve em português (`inicio`, `fim`, `passo`, `faltando`): as chaves são as dele.
 */

import { ProbeResult, type ProbeFrames } from '@/lib/agent/protocol';
import { ValidationError } from '@/lib/errors';
import { parseFrames } from '@/lib/frames';

import { frameRangeLabel } from './tasks';

function invalid(message: string): ValidationError {
  return new ValidationError(message, [{ path: 'probe', message, code: 'invalid_probe' }]);
}

/** A faixa, quando o campo não é o `{ erro }` de uma leitura que falhou. */
function rangeOf(frames: ProbeFrames | { erro: string } | undefined): ProbeFrames | null {
  return frames !== undefined && 'inicio' in frames ? frames : null;
}

function takesOf(probe: ProbeResult) {
  return Array.isArray(probe.takes) ? probe.takes : [];
}

/** A faixa de frames que vale para o job: a do take pedido, a do take atual, ou a do render. */
export function probeFrameRange(probe: ProbeResult, take: string | null): ProbeFrames {
  const takes = takesOf(probe);
  if (take !== null) {
    const found = takes.find((candidate) => candidate.nome === take);
    if (found === undefined) throw invalid(`The take "${take}" is not in the scene.`);
    const range = rangeOf(found.frames);
    if (range === null) throw invalid(`The frame range of the take "${take}" could not be read.`);
    return range;
  }
  const current = rangeOf(takes.find((candidate) => candidate.atual === true)?.frames);
  if (current !== null) return current;
  const render = probe.render !== undefined && !('erro' in probe.render) ? rangeOf(probe.render.frames) : null;
  if (render === null) throw invalid("The scene's frame range could not be read.");
  return render;
}

/**
 * O frame da régua quando a faixa da cena (do take do job) é "Current Frame"; `null` nos outros modos
 * (All Frames, Preview Range, Manual), ou sem faixa legível.
 */
export function currentFrameOnly(json: unknown, take: string | null): number | null {
  const parsed = ProbeResult.safeParse(json);
  if (!parsed.success) return null;
  try {
    const range = probeFrameRange(parsed.data, take);
    return range.modo === 'current' ? range.inicio : null;
  } catch {
    return null;
  }
}

/** Os frames da cena, já como a lista que `formatFrames` e `chunkFrames` usam. */
export function framesFromProbe(probe: ProbeResult, take: string | null): number[] {
  const range = probeFrameRange(probe, take);
  return parseFrames(frameRangeLabel(range.inicio, range.fim, range.passo));
}

// ─────────────────────────────── As texturas faltando ───────────────────────────────

/** O tipo do material dono da textura, como o probe v3 diz (`null`: o dono não é material). */
export type MaterialType = 'standard' | 'redshift' | 'other' | null;

const MATERIAL_TYPE: Readonly<Record<string, MaterialType>> = { padrao: 'standard', redshift: 'redshift', outro: 'other' };

export interface MissingTexture {
  /** O nome do arquivo, sem a pasta (`wood.jpg`). */
  readonly file: string;
  /** O material (ou objeto) que usa a textura. */
  readonly owner: string | null;
  readonly materialType: MaterialType;
  /** Entra no render (o material está em uso, ou o dono é um objeto). `null`: não se sabe. */
  readonly inUse: boolean | null;
  /** Bloqueia o envio: faltando + em uso + material padrão do C4D. */
  readonly blocks: boolean;
}

function leafName(path: string): string {
  return path.split(/[\\/]/u).pop() ?? path;
}

/**
 * As texturas faltando da cena, as que bloqueiam primeiro. Do probe v2 (sem o tipo do material),
 * nenhuma bloqueia: não dá para saber.
 */
export function missingTextures(json: unknown): MissingTexture[] {
  const parsed = ProbeResult.safeParse(json);
  if (!parsed.success) return [];
  const assets = parsed.data.assets !== undefined && !('erro' in parsed.data.assets) ? parsed.data.assets : null;
  const list = assets?.lista ?? [];
  const rows = list.map(
    (item): MissingTexture => ({
      file: item.arquivo === null ? '(no file name)' : leafName(item.arquivo),
      owner: item.dono ?? null,
      materialType: typeof item.tipoMaterial === 'string' ? (MATERIAL_TYPE[item.tipoMaterial] ?? 'other') : null,
      inUse: item.usado ?? null,
      // O probe já decidiu (`bloqueia`); a conta é refeita aqui para não confiar num campo solto.
      blocks: item.bloqueia === true && item.usado === true && item.tipoMaterial === 'padrao',
    }),
  );
  return [...rows.filter((row) => row.blocks), ...rows.filter((row) => !row.blocks)];
}

/**
 * A linha de uma textura faltando, para a tela: o arquivo, o dono e o que acontece no render.
 * `wood.jpg is missing (standard material "Floor"). Cinema 4D stops the render…`
 */
export function missingTextureNote(texture: MissingTexture): string {
  const kind = texture.materialType === 'redshift' ? 'Redshift material' : texture.materialType === 'standard' ? 'standard material' : 'used by';
  const owner = texture.owner === null ? '' : ` (${kind} "${texture.owner}")`;
  const effect = texture.blocks
    ? 'Cinema 4D stops the render. Fix it in the scene and upload again.'
    : texture.inUse === false
      ? 'Not used in the render.'
      : texture.materialType === 'redshift'
        ? 'Redshift renders without it and only warns.'
        : 'The render goes on without it; check the result.';
  return `${texture.file} is missing${owner}. ${effect}`;
}

/** As texturas que impedem o job de sair para a farm (vazio: nada bloqueia). */
export function blockingTextures(json: unknown): MissingTexture[] {
  return missingTextures(json).filter((row) => row.blocks);
}

/**
 * A frase do bloqueio, para a tela, a linha do tempo e o 409: qual textura falta e em qual material.
 * `null` quando nada bloqueia.
 */
export function blockingMessage(json: unknown): string | null {
  const blocking = blockingTextures(json);
  const first = blocking[0];
  if (first === undefined) return null;
  const where = first.owner === null ? '' : ` in the material "${first.owner}"`;
  const more = blocking.length > 1 ? ` (and ${blocking.length - 1} more)` : '';
  return `The texture ${first.file} is missing${where}${more}, and Cinema 4D stops the render when a standard material in use has a missing texture. Fix it in the scene and upload again.`;
}

// ─────────────────────────────── O resumo da tela ───────────────────────────────

export interface ProbeSummary {
  /** `1920 × 1080`. */
  readonly resolution: string | null;
  /** A faixa de frames da cena (`120-360`), do take do job. */
  readonly sceneFrames: string | null;
  /** A cena está em "Current Frame": o frame da régua (com os frames da cena, sairia só ele). */
  readonly currentFrame: number | null;
  /** Texturas faltando: todas, e as que entram no render (v2 do probe). */
  readonly missing: number | null;
  readonly missingInUse: number | null;
  /** Até cinco nomes, para a tela. */
  readonly missingFiles: readonly string[];
  /** As texturas faltando, com o dono e o tipo do material (probe v3), as que bloqueiam primeiro. */
  readonly missingTextures: readonly MissingTexture[];
  /** A frase do bloqueio (textura faltando em material padrão em uso), ou `null`. */
  readonly blocked: string | null;
  /** Os takes da cena (o atual marcado). */
  readonly takes: readonly { readonly name: string; readonly current: boolean }[];
  /** A versão do C4D que leu a cena (`2026.4`). */
  readonly c4dVersion: string | null;
}

/** `2026400` → `2026.4`; `2026401` → `2026.4.1`. */
export function c4dVersionLabel(version: number): string {
  const major = Math.floor(version / 1000);
  const minor = Math.floor((version % 1000) / 100);
  const patch = version % 100;
  return patch === 0 ? `${major}.${minor}` : `${major}.${minor}.${patch}`;
}

/** O resumo do JSON guardado no job, ou `null` quando não há probe (ou ele não se lê mais). */
export function summarizeProbe(json: unknown, take: string | null): ProbeSummary | null {
  const parsed = ProbeResult.safeParse(json);
  if (!parsed.success) return null;
  const probe = parsed.data;
  const render = probe.render !== undefined && !('erro' in probe.render) ? probe.render : null;
  const takeRow = takesOf(probe).find((candidate) => (take === null ? candidate.atual === true : candidate.nome === take));
  const width = takeRow?.largura ?? render?.largura;
  const height = takeRow?.altura ?? render?.altura;
  let sceneFrames: string | null = null;
  const currentFrame = currentFrameOnly(probe, take);
  try {
    const range = probeFrameRange(probe, take);
    sceneFrames = frameRangeLabel(range.inicio, range.fim, range.passo);
  } catch {
    sceneFrames = null;
  }
  const assets = probe.assets !== undefined && !('erro' in probe.assets) ? probe.assets : null;
  const files = assets?.lista?.map((item) => item.arquivo).filter((name): name is string => name !== null) ?? assets?.exemplos ?? [];
  return {
    resolution: width !== undefined && height !== undefined ? `${width} × ${height}` : null,
    sceneFrames,
    currentFrame,
    missing: assets?.faltando ?? null,
    missingInUse: assets?.faltandoEmUso ?? null,
    missingFiles: files.slice(0, 5).map(leafName),
    missingTextures: missingTextures(probe),
    blocked: blockingMessage(probe),
    takes: takesOf(probe).map((candidate) => ({ name: candidate.nome, current: candidate.atual === true })),
    c4dVersion: probe.versaoC4D === undefined ? null : c4dVersionLabel(probe.versaoC4D),
  };
}
