/**
 * A BUSCA DA LISTA DE JOBS (21/10/2026): começa com 3 caracteres, acha por pedaço, pulando letras e com
 * erro de digitação, sem acento nem caixa; o mais perto primeiro; e o switch "só os meus".
 */
import { describe, expect, it } from 'vitest';

import { filterJobs, isSearching, matchCost, searchableOf } from '@/lib/jobs/search';

const ROWS = [
  { number: 34, name: 'SC07_Processador_SH020_WIDE', owner: 'Davi Lima', mine: false },
  { number: 29, name: 'Harbor_CENA02', owner: 'Leo martins', mine: true },
  { number: 27, name: 'Harbor_CENA01', owner: 'Leo martins', mine: true },
  { number: 9, name: 'Loom — Versão Final', owner: 'Nina', mine: false },
  { number: 3, name: 'CENA04', owner: 'Leo martins', mine: true },
] as const;

const numbers = (query: string, mine = false): number[] => filterJobs(ROWS, query, mine).map((row) => row.number);

describe('the jobs search', () => {
  it('starts at 3 characters: shorter, everything shows', () => {
    expect(isSearching('sc')).toBe(false);
    expect(isSearching('  sc  ')).toBe(false);
    expect(isSearching('sc0')).toBe(true);
    expect(numbers('ok')).toEqual([34, 29, 27, 9, 3]);
  });

  it('finds by a piece of the name, the owner or the number, without case or accents', () => {
    expect(numbers('proces')).toEqual([34]);
    expect(numbers('harbor')).toEqual([29, 27]);
    expect(numbers('davi')).toEqual([34]);
    expect(numbers('versao')).toEqual([9]);
    expect(numbers('#34')).toEqual([34]);
  });

  it('every word has to match somewhere', () => {
    expect(numbers('harbor cena01')).toEqual([27]);
    expect(numbers('cena leo')).toEqual([29, 27, 3]);
    expect(numbers('harbor davi')).toEqual([]);
  });

  it('finds with letters skipped inside one word', () => {
    expect(numbers('prcssdr')).toEqual([34]);
    expect(numbers('hrbr')).toEqual([29, 27]);
  });

  it('finds with a typo: a swapped, missing or extra letter', () => {
    expect(numbers('porcessador')).toEqual([34]);
    expect(numbers('harbro')).toEqual([29, 27]);
    expect(numbers('looom')).toEqual([9]);
  });

  it('a typo never crosses a number: "cena01" is not "CENA02"', () => {
    expect(numbers('cena01')).toEqual([27]);
    expect(numbers('sh0311')).toEqual([]);
  });

  it('puts the cleanest match first, and keeps the list order between equals', () => {
    const rows = [
      { number: 2, name: 'Prcssd test', owner: 'A', mine: false },
      { number: 1, name: 'Processador', owner: 'B', mine: false },
    ];
    expect(filterJobs(rows, 'prcssd', false).map((row) => row.number)).toEqual([2, 1]);
    expect(filterJobs(rows, 'process', false).map((row) => row.number)).toEqual([1]);
    expect(matchCost('proces', searchableOf(ROWS[0]))).toBe(0);
    expect(matchCost('prcssdr', searchableOf(ROWS[0]))).toBe(1);
    expect(matchCost('porcessador', searchableOf(ROWS[0]))).toBe(2);
  });

  it('a word under 3 letters only matches as a piece', () => {
    expect(numbers('sc 07')).toEqual([34]);
    expect(numbers('cena zz')).toEqual([]);
  });

  it('does not match what is far off', () => {
    expect(numbers('comet')).toEqual([]);
    expect(numbers('xyz')).toEqual([]);
  });

  it('"only mine" keeps the jobs the person sent, with or without a search', () => {
    expect(numbers('', true)).toEqual([29, 27, 3]);
    expect(numbers('cena', true)).toEqual([29, 27, 3]);
    expect(numbers('davi', true)).toEqual([]);
  });
});
