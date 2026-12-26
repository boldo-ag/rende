/**
 * A FORÇA DE UMA SENHA (etapa 8b) — puro, usado pela tela (a barra) e pelo servidor (a recusa). O que mais conta é o
 * TAMANHO; regra de símbolo e maiúscula só faz a pessoa escrever `Senha123!`.
 */

export const PASSWORD_MIN = 10;
/** Um teto, para ninguém mandar um livro para o `scrypt`. */
export const PASSWORD_MAX = 200;

const COMMON = ['password', 'senha', '12345', 'qwerty', 'abc123', 'iloveyou', 'admin', 'letmein', 'welcome', 'render', 'rende'];

export type Strength = 'weak' | 'fair' | 'strong';

/** Por que esta senha não serve, em inglês, ou `null`. `about`: o email e o nome da pessoa. */
export function passwordProblem(password: string, about: readonly string[] = []): string | null {
  if (password.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters.`;
  if (password.length > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters.`;
  const plain = password.toLowerCase();
  if (new Set(plain).size < 5) return 'Use more different characters.';
  // O que sobra depois de tirar a palavra comum é a senha de verdade.
  const words = [...COMMON, ...about.flatMap((text) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u)).filter((word) => word.length >= 4)];
  const left = words.reduce((text, word) => text.replaceAll(word, ''), plain);
  return left.length < 5 ? 'This password is easy to guess. Try a few words together.' : null;
}

export function passwordStrength(password: string, about: readonly string[] = []): Strength {
  if (passwordProblem(password, about) !== null) return 'weak';
  const kinds = [/\p{Ll}/u, /\p{Lu}/u, /\p{N}/u, /[^\p{L}\p{N}]/u].filter((kind) => kind.test(password)).length;
  return password.length >= 16 || (password.length >= 12 && kinds >= 3) ? 'strong' : 'fair';
}
