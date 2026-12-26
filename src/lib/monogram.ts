/**
 * O QUE VAI DENTRO DO CÍRCULO do avatar quando não há foto: duas letras (copiado de outro app nosso,
 * `src/lib/assignees/item-assignees.ts`).
 *
 * A primeira letra do primeiro nome e a do ÚLTIMO — `Leo martins` vira `LM`, e não `LE`.
 * Pedaços de ligação (`de`, `da`, `dos`, `van`, `von`) não contam: `Ana de Souza` é `AS`. Nome
 * de uma palavra devolve as duas primeiras letras dela. Sem nome, cai no email, porque um
 * círculo vazio não diz quem é ninguém.
 */

const LIGACOES = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'van', 'von', 'del', 'di', 'la']);

export function monogram(name: string | null, email: string): string {
  // Só letras e números contam: `Ana (Mercury)` é `AM`, e não `A(`.
  const partes = (name ?? '')
    .trim()
    .split(/\s+/u)
    .map((parte) => parte.replace(/[^\p{L}\p{N}]/gu, ''))
    .filter((parte) => parte !== '' && !LIGACOES.has(parte.toLowerCase()));

  if (partes.length >= 2) {
    return `${partes[0]?.charAt(0) ?? ''}${partes.at(-1)?.charAt(0) ?? ''}`.toUpperCase();
  }
  if (partes.length === 1) return (partes[0] as string).slice(0, 2).toUpperCase();

  // Sem nome: o email. `leo.martins@example.com` vira `LM`; `leo@example.com` vira `LE`.
  const local = email.split('@')[0] ?? '';
  const pedacos = local.split(/[._-]+/u).filter((parte) => parte !== '');
  if (pedacos.length >= 2) {
    return `${pedacos[0]?.charAt(0) ?? ''}${pedacos[1]?.charAt(0) ?? ''}`.toUpperCase();
  }
  return (local.slice(0, 2) || '?').toUpperCase();
}
