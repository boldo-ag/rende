/**
 * AS PLACAS QUE O "ADD MACHINE › CLOUD" OFERECE (marco 11, 16/10/2026) — puro: o estoque e o preço vêm
 * do provedor (`inventory()`: a Shadeform desde 29/10/2026, `shadeform.ts`; antes a Massed, `massed.ts`),
 * e daqui sai só o que serve para o Redshift, em 1, 2, 4 ou 8 placas por máquina.
 *
 * Ficam de fora as de datacenter (H100, A100: sem RT core, caras para render), as "spot" (o provedor pode
 * tomar de volta no meio do job) e as variações de RAM. As RTX PRO são as Blackwell (o nome curto cabe na linha). A RTX 6000 Ada é a de melhor custo por frame
 * medido; a RTX PRO 6000 só para cena que passa de 48 GB; a A6000 é ~1,8× mais lenta.
 */

import { DEFAULT_RECIPE } from '@/lib/recipes/ids';

import type { CloudRenderer } from './renderers';

/** O que o provedor diz de um produto agora. */
export interface InventoryItem {
  /** Preço por hora, em centavos de dólar. */
  readonly cents: number;
  /** Em quantos lugares está livre agora (todas as regiões e, na Shadeform, todas as nuvens). */
  readonly available: number;
}

/** O estoque, pelo nome do produto (`gpu_4x_6000_ada`). */
export type CloudInventory = Readonly<Record<string, InventoryItem>>;

export type ModelTag = 'best' | 'big' | 'slow' | null;

interface ModelSpec {
  readonly id: string;
  readonly label: string;
  readonly vramGB: number;
  /** O fim do nome do produto: `gpu_<n>x_<suffix>`. */
  readonly suffix: string;
  readonly tag: ModelTag;
}

/** Na ordem da tela: a recomendada primeiro. */
export const CLOUD_MODELS: readonly ModelSpec[] = [
  { id: 'ada', label: 'RTX 6000 Ada', vramGB: 48, suffix: '6000_ada', tag: 'best' },
  { id: 'l40s', label: 'L40S', vramGB: 48, suffix: 'l40s', tag: null },
  { id: 'l40', label: 'L40', vramGB: 48, suffix: 'l40', tag: null },
  // As de jogo (29/10/2026, na Shadeform): a 4090 é a das torres; a 5090, mais rápida, com 32 GB.
  { id: 'rtx5090', label: 'RTX 5090', vramGB: 32, suffix: 'rtx5090', tag: null },
  { id: 'rtx4090', label: 'RTX 4090', vramGB: 24, suffix: 'rtx4090', tag: null },
  { id: 'pro4500', label: 'RTX PRO 4500', vramGB: 32, suffix: 'pro_4500_blackwell', tag: null },
  { id: 'pro6000', label: 'RTX PRO 6000', vramGB: 96, suffix: 'pro_6000_blackwell', tag: 'big' },
  { id: 'a6000', label: 'RTX A6000', vramGB: 48, suffix: 'a6000', tag: 'slow' },
];

/** Quantas placas uma máquina pode ter. */
export const CLOUD_SIZES = [1, 2, 4, 8] as const;

/** O padrão da tela: 4× RTX 6000 Ada, a melhor configuração medida (13/10/2026, ~2 torres por licença). */
export const DEFAULT_PRODUCT = 'gpu_4x_6000_ada';

export function productName(suffix: string, gpus: number): string {
  return `gpu_${gpus}x_${suffix}`;
}

export interface CloudSize {
  readonly gpus: number;
  readonly product: string;
  readonly cents: number | null;
  readonly available: number;
}

export interface CloudModel {
  readonly id: string;
  readonly label: string;
  readonly vramGB: number;
  readonly tag: ModelTag;
  readonly sizes: readonly CloudSize[];
}

/** O catálogo da tela, com o estoque de agora. O tamanho que o provedor não vende vem sem preço e sem estoque. */
export function cloudCatalog(inventory: CloudInventory): CloudModel[] {
  return CLOUD_MODELS.map((model) => ({
    id: model.id,
    label: model.label,
    vramGB: model.vramGB,
    tag: model.tag,
    sizes: CLOUD_SIZES.map((gpus) => {
      const product = productName(model.suffix, gpus);
      const item = inventory[product];
      return { gpus, product, cents: item?.cents ?? null, available: item?.available ?? 0 };
    }),
  }));
}

/**
 * A placa que a tela deixa escolhida (16/10/2026, o "Turn on"): a pedida (`wanted`, a da última vez ou a
 * padrão), se o provedor tem; senão a mesma placa com a quantidade mais perto (empate: a menor); senão a
 * próxima placa da lista, com a quantidade mais perto. `null`: nada em estoque.
 */
export function pickProduct(models: readonly CloudModel[], wanted: string | null): string | null {
  const free = (size: CloudSize): boolean => size.available > 0 && size.cents !== null;
  const target = wanted === null ? undefined : models.flatMap((model) => model.sizes.map((size) => ({ model, size }))).find((item) => item.size.product === wanted);
  if (target !== undefined && free(target.size)) return target.size.product;
  const gpus = target?.size.gpus ?? 4;
  const nearest = (model: CloudModel): string | null =>
    [...model.sizes].filter(free).sort((a, b) => Math.abs(a.gpus - gpus) - Math.abs(b.gpus - gpus) || a.gpus - b.gpus)[0]?.product ?? null;
  if (target !== undefined) {
    const same = nearest(target.model);
    if (same !== null) return same;
  }
  for (const model of models) {
    const product = nearest(model);
    if (product !== null) return product;
  }
  return null;
}

/** `4× RTX 6000 Ada`, para qualquer produto do catálogo; `null` para o que a tela não oferece. */
export function productLabel(product: string): string | null {
  for (const model of CLOUD_MODELS) for (const gpus of CLOUD_SIZES) if (productName(model.suffix, gpus) === product) return `${gpus}× ${model.label}`;
  return null;
}

export interface CloudOffer {
  readonly product: string;
  /** `4× RTX 6000 Ada`. */
  readonly label: string;
  readonly gpus: number;
  readonly cents: number;
  readonly available: number;
}

/** O produto escolhido, se ele é do catálogo; `null` para o que a tela não oferece. */
export function findOffer(inventory: CloudInventory, product: string): CloudOffer | null {
  for (const model of CLOUD_MODELS) {
    for (const gpus of CLOUD_SIZES) {
      if (productName(model.suffix, gpus) !== product) continue;
      const item = inventory[product];
      return { product, label: `${gpus}× ${model.label}`, gpus, cents: item?.cents ?? 0, available: item?.available ?? 0 };
    }
  }
  return null;
}

/** `US$ 3.16`. */
/**
 * "When idle for 15 min": a máquina da nuvem pronta e sem tarefa desliga sozinha depois disso. Eram 30 (tempo
 * pago à toa, 21/10/2026); 5 desligou a CLOUD-01 entre um job e o seguinte (22/10/2026).
 * Aqui, e não em `vms.ts`, porque o formulário (client) mostra.
 */
export const IDLE_MINUTES = 15;

export function formatUsd(cents: number): string {
  return `US$ ${(Math.max(0, Math.round(cents)) / 100).toFixed(2)}`;
}

/** Quanto a VM custou: o preço por hora vezes o tempo ligada (estimativa; a fatura é a do provedor). */
export function vmCostCents(vm: { readonly centsPerHour: number; readonly createdAt: Date; readonly terminatedAt: Date | null }, now: Date): number {
  const end = vm.terminatedAt ?? now;
  const hours = Math.max(0, end.getTime() - vm.createdAt.getTime()) / 3_600_000;
  return Math.round(vm.centsPerHour * hours);
}

/** Os nomes que o "Add machine › Cloud" sugere, na ordem. */
export const CLOUD_NAMES = ['CLOUD-01', 'CLOUD-02', 'CLOUD-03', 'CLOUD-04', 'CLOUD-05', 'CLOUD-06', 'CLOUD-07', 'CLOUD-08', 'CLOUD-09', 'CLOUD-10'] as const;

/** O primeiro nome livre: que não existe, ou que é de uma máquina da nuvem desligada (ela volta). */
export function suggestCloudName(taken: ReadonlySet<string>): string {
  for (const name of CLOUD_NAMES) if (!taken.has(name)) return name;
  for (let n = 2; ; n += 1) {
    const name = `CLOUD-EXTRA-${n}`;
    if (!taken.has(name)) return name;
  }
}

// ─────────────────────────────── Os renderizadores (etapa 6) ───────────────────────────────

/** Os escolhidos que esta farm ainda instala; sem nenhum, o Redshift (ou o primeiro que há). */
export function pickRecipes(renderers: readonly CloudRenderer[], wanted: readonly string[]): readonly string[] {
  const kept = wanted.filter((id) => renderers.some((item) => item.id === id));
  if (kept.length > 0) return kept;
  const first = renderers.find((item) => item.id === DEFAULT_RECIPE) ?? renderers[0];
  return first === undefined ? [] : [first.id];
}

/** O que a máquina vai rodar e gastar de licença: `4 renders at once, 1 GPU each · uses 1 Maxon license`. */
export function machineNote(gpus: number, maxon: boolean): string {
  const renders = gpus === 1 ? '1 render at a time' : `${gpus} renders at once, 1 GPU each`;
  return `${renders} · ${maxon ? 'uses 1 Maxon license' : 'no Maxon license'} · ready in about 5 minutes`;
}
