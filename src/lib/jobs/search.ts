/**
 * A BUSCA DA LISTA DE JOBS (`/jobs`, 21/10/2026): aceita erro de digitação e começa com 3
 * letras, e ao lado um switch para ver só os jobs que a pessoa mandou. Pura: roda no servidor, em
 * todos os jobs que a pessoa vê (`listJobs`, desde 13/11/2026), e na tela, sobre as linhas que ela já tem,
 * para a resposta sair enquanto a pessoa digita.
 *
 * ONDE PROCURA: o número (`#34`), o nome do job e o dono. Sem acento e sem caixa ("processador" acha
 * "Processador"). Cada palavra digitada tem que achar lugar; o job que acha de jeito mais limpo vem
 * antes, e entre os iguais vale a ordem da lista (o mais novo primeiro). Cada palavra acha:
 *
 *   0  por pedaço:        "proces" em "SC07_Processador"
 *   1  pulando letras:    "prcssdr" em "Processador" (dentro de UMA palavra do job)
 *   2  com erro de digitação: "porcessador" (uma letra trocada, sobrando ou faltando; duas, a partir de
 *      8 letras), contra o começo de cada palavra do job. Só palavra sem número: "cena01" não acha
 *      "CENA02", que é outra cena
 *
 * Palavra de menos de 3 letras só acha por pedaço ("sc 03"): o resto pegaria quase tudo.
 */

/** A busca começa com 3 caracteres (sem contar os espaços das pontas). */
export const SEARCH_MIN_CHARS = 3;

/** Sem acento, em minúsculas. */
export function foldText(text: string): string {
  return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
}

function isSubsequence(needle: string, word: string): boolean {
  let at = 0;
  for (const char of word) {
    if (char === needle[at]) at += 1;
    if (at === needle.length) return true;
  }
  return false;
}

/** A distância de edição com a troca de duas letras vizinhas (a do "porcessador"). */
function editDistance(a: string, b: string): number {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const row = rows[i] as number[];
      const up = rows[i - 1] as number[];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = Math.min((up[j] as number) + 1, (row[j - 1] as number) + 1, (up[j - 1] as number) + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j] as number, ((rows[i - 2] as number[])[j - 2] as number) + 1);
    }
  }
  return (rows[a.length] as number[])[b.length] as number;
}

/** Com erro de digitação: contra o começo da palavra, do tamanho da busca (uma letra a mais ou a menos). */
function nearWord(token: string, word: string): boolean {
  const allowed = token.length >= 8 ? 2 : 1;
  for (let size = token.length - allowed; size <= token.length + allowed; size += 1) {
    if (size >= 1 && size <= word.length && editDistance(token, word.slice(0, size)) <= allowed) return true;
  }
  return false;
}

/** O quanto custou achar a palavra (0, 1 ou 2), ou `null`: não achou. */
function tokenCost(token: string, text: string, words: readonly string[]): number | null {
  if (text.includes(token)) return 0;
  if (token.length < SEARCH_MIN_CHARS) return null;
  if (words.some((word) => isSubsequence(token, word))) return 1;
  if (token.length >= 4 && !/\p{N}/u.test(token) && words.some((word) => nearWord(token, word))) return 2;
  return null;
}

/** O texto onde a busca procura, uma vez por job. */
export interface Searchable {
  readonly text: string;
  readonly words: readonly string[];
}

export function searchableOf(row: { readonly number: number; readonly name: string; readonly owner: string }): Searchable {
  const text = foldText(`#${row.number} ${row.name} ${row.owner}`);
  return { text, words: text.split(/[^\p{L}\p{N}]+/u).filter((word) => word !== '') };
}

/** O custo do job para a busca (menor = mais perto), ou `null`: ele não aparece. */
export function matchCost(query: string, target: Searchable): number | null {
  let total = 0;
  for (const token of foldText(query).split(/\s+/u).filter((part) => part !== '')) {
    const cost = tokenCost(token, target.text, target.words);
    if (cost === null) return null;
    total += cost;
  }
  return total;
}

export function isSearching(query: string): boolean {
  return query.trim().length >= SEARCH_MIN_CHARS;
}

/** As linhas que ficam: só as da pessoa (`mine`), e as que a busca acha, a mais perto primeiro. */
export function filterJobs<T extends { readonly number: number; readonly name: string; readonly owner: string; readonly mine: boolean }>(rows: readonly T[], query: string, mine: boolean): readonly T[] {
  const own = mine ? rows.filter((row) => row.mine) : rows;
  if (!isSearching(query)) return own;
  return own
    .map((row, index) => ({ row, index, cost: matchCost(query, searchableOf(row)) }))
    .filter((hit): hit is { row: T; index: number; cost: number } => hit.cost !== null)
    .sort((a, b) => a.cost - b.cost || a.index - b.index)
    .map((hit) => hit.row);
}
