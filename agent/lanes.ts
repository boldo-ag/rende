/**
 * AS PISTAS DE RENDER (0.8.0, "duas pistas por máquina") — quantos `Commandline` rodam ao mesmo
 * tempo na máquina, e com quais GPUs cada um.
 *
 * POR QUÊ (medido em 13/10/2026): cada frame tem duas fases, uma depois da outra — a
 * de CPU fora do Redshift (preparar a cena, gravar PNG, EXR e Cryptomatte, quase tudo num núcleo só:
 * ~34 s na VM 4× RTX 6000 Ada, ~23 s na torre 2× 4090) e a de GPU do Redshift (~29 s na VM, ~56 s
 * na torre). Na fase de CPU, as GPUs ficam paradas. Com duas pistas, cada uma com metade das GPUs,
 * uma usa a CPU enquanto a outra usa as GPUs: o "GPUs per task" com tarefas simultâneas do Deadline.
 *
 * O PLANO (`planLanes`, puro):
 *   - uma pista sem `gpuGroups`: sem `-redshift-gpu` (o Redshift usa as GPUs da preferência dele,
 *     todas — o de sempre);
 *   - `gpuGroups` à mão: cada grupo é uma pista, com `-redshift-gpu i` para cada GPU dele;
 *   - N pistas sem grupos: as GPUs achadas divididas por igual, em ordem (4 GPUs → 0,1 e 2,3; 2 GPUs
 *     → 0 e 1; 3 GPUs → 0,1 e 2, com um aviso). Menos GPUs que pistas, ou nenhuma achada: erro de
 *     configuração (diga os grupos à mão);
 *   - macOS (Metal): as pistas valem, SEM `-redshift-gpu` (as duas dividem a GPU do Mac). É o que deixa
 *     testar a mecânica neste Mac; os grupos, se vierem, são ignorados com um aviso.
 *
 * AS PASTAS DIVIDIDAS (`SharedFolders`): duas pistas podem renderizar dois blocos do MESMO job ao
 * mesmo tempo, com a mesma pasta de saída (`out/job-N`) e a mesma cena no cache. Cada passo da
 * tarefa só olha os frames dela (`outputs.ts`, `live-frames.ts`); o que não tem frame no nome (um
 * arquivo só para o job inteiro) não tem dono certo quando outra tarefa usou a mesma pasta ao mesmo
 * tempo — e então fica de fora. Uma pista só (o de sempre): nada muda.
 */

import { ConfigError, type Platform } from './config';

/** Uma pista: o número dela (de 0, o `lane` do `claim`) e as GPUs (vazio: sem `-redshift-gpu`). */
export interface LanePlan {
  readonly index: number;
  readonly gpus: readonly number[];
}

export interface LanesInput {
  readonly platform: Platform;
  readonly renderLanes: number;
  readonly gpuGroups: readonly (readonly number[])[] | null;
  /** Quantas GPUs o agente achou (`system.ts`). 0: não achou nenhuma. */
  readonly gpuCount: number;
}

export interface LanesResult {
  readonly lanes: readonly LanePlan[];
  /** Avisos para o log (grupos ignorados no Mac, divisão desigual, GPU que não deu para conferir). */
  readonly warnings: readonly string[];
}

/** As GPUs `0..count-1` divididas em `lanes` grupos seguidos, o mais por igual possível. */
export function splitGpus(count: number, lanes: number): number[][] {
  const base = Math.floor(count / lanes);
  const extra = count % lanes;
  const groups: number[][] = [];
  let next = 0;
  for (let lane = 0; lane < lanes; lane += 1) {
    const size = base + (lane < extra ? 1 : 0);
    groups.push(Array.from({ length: size }, (_, i) => next + i));
    next += size;
  }
  return groups;
}

/** As pistas desta máquina. Lança `ConfigError` com a frase para quem instala. */
export function planLanes(input: LanesInput): LanesResult {
  const warnings: string[] = [];
  const lanes = Math.max(1, Math.trunc(input.renderLanes));
  if (input.platform === 'darwin') {
    if (input.gpuGroups !== null) warnings.push('gpuGroups is ignored on macOS: the lanes share the Mac GPU (no -redshift-gpu).');
    return { lanes: Array.from({ length: lanes }, (_, index) => ({ index, gpus: [] })), warnings };
  }
  if (input.gpuGroups !== null) {
    const highest = Math.max(...input.gpuGroups.flat());
    if (input.gpuCount === 0) warnings.push(`no GPU was found to check gpuGroups against; using them as they are (${describeGroups(input.gpuGroups)}).`);
    else if (highest >= input.gpuCount) {
      throw new ConfigError(`gpuGroups uses GPU ${highest}, but this machine has ${input.gpuCount} GPU${input.gpuCount === 1 ? '' : 's'} (0-${input.gpuCount - 1}).`);
    }
    return { lanes: input.gpuGroups.map((gpus, index) => ({ index, gpus: [...gpus] })), warnings };
  }
  if (lanes === 1) return { lanes: [{ index: 0, gpus: [] }], warnings };
  if (input.gpuCount === 0) {
    throw new ConfigError(`renderLanes is ${lanes}, but no GPU was found to split between the lanes. Set gpuGroups (like [[0,1],[2,3]]), or renderLanes 1.`);
  }
  if (input.gpuCount < lanes) {
    throw new ConfigError(`renderLanes is ${lanes}, but this machine has ${input.gpuCount} GPU${input.gpuCount === 1 ? '' : 's'}: each lane needs at least one. Use renderLanes ${input.gpuCount}, or 1.`);
  }
  const groups = splitGpus(input.gpuCount, lanes);
  if (input.gpuCount % lanes !== 0) warnings.push(`${input.gpuCount} GPUs do not split evenly into ${lanes} lanes: ${describeGroups(groups)}.`);
  return { lanes: groups.map((gpus, index) => ({ index, gpus })), warnings };
}

/** `0,1 | 2,3`, para o log. */
export function describeGroups(groups: readonly (readonly number[])[]): string {
  return groups.map((group) => group.join(',')).join(' | ');
}

/** `2 render lanes (lane 0: GPUs 0,1; lane 1: GPUs 2,3)`, para o log. */
export function describeLanes(lanes: readonly LanePlan[]): string {
  if (lanes.length === 1 && (lanes[0]?.gpus.length ?? 0) === 0) return '1 render lane';
  const each = lanes.map((lane) => `lane ${lane.index}: ${lane.gpus.length === 0 ? 'no GPU flag' : `GPU${lane.gpus.length === 1 ? '' : 's'} ${lane.gpus.join(',')}`}`);
  return `${lanes.length} render lane${lanes.length === 1 ? '' : 's'} (${each.join('; ')})`;
}

// ─────────────────────────────── As pastas divididas ───────────────────────────────

/** Uma tarefa usando umas pastas: `shared` vira `true` se outra tarefa usou alguma delas ao mesmo tempo. */
export interface FolderUse {
  readonly shared: boolean;
  leave(): void;
}

/**
 * Quem está usando cada pasta (a do job e a da cena) agora, neste agente. Uma tarefa que, em algum
 * momento, dividiu uma pasta com outra fica marcada (`shared`): o que não tem frame no nome não tem
 * dono certo, e ela não o leva.
 */
export class SharedFolders {
  private readonly users = new Map<string, Set<{ shared: boolean }>>();

  enter(folders: readonly string[]): FolderUse {
    const me = { shared: false };
    const mine = [...new Set(folders)];
    for (const folder of mine) {
      const set = this.users.get(folder) ?? new Set();
      for (const other of set) {
        other.shared = true;
        me.shared = true;
      }
      set.add(me);
      this.users.set(folder, set);
    }
    let left = false;
    return {
      get shared() {
        return me.shared;
      },
      leave: () => {
        if (left) return;
        left = true;
        for (const folder of mine) {
          const set = this.users.get(folder);
          set?.delete(me);
          if (set?.size === 0) this.users.delete(folder);
        }
      },
    };
  }
}

/** As pastas deste agente (as pistas são do mesmo processo). */
export const sharedFolders = new SharedFolders();
