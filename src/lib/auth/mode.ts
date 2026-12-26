/**
 * COMO SE ENTRA NESTE RENDE (22/12/2026, etapa 8b de notas internas) — um login por servidor:
 *
 *   conta     as cinco variáveis `CONTA_*` (a empresa): o login é o da Conta, e o de senha NÃO existe (as rotas dão 404).
 *   password  nenhuma delas: email e senha, no banco do próprio Rende (`local.ts`), com o Setup da primeira vez.
 *   off       só algumas: alguém ligou a Conta pela metade. Ninguém entra (falha fechada): cair para a senha abriria
 *             numa farm da Conta uma porta que ninguém pediu.
 *
 * Puro: lê só o ambiente.
 */

import { NotFoundError } from '@/lib/errors';

import { CONTA_ENV_VARS, readContaEnv } from './conta-regras';

export type LoginMode = 'conta' | 'password' | 'off';

type Env = Readonly<Record<string, string | undefined>>;

export function loginMode(env: Env = process.env): LoginMode {
  if (readContaEnv(env) !== null) return 'conta';
  return CONTA_ENV_VARS.some((name) => (env[name]?.trim() ?? '') !== '') ? 'off' : 'password';
}

/** A primeira linha de tudo que é do login por senha: noutro modo, a rota não existe. */
export function requirePasswordLogin(): void {
  if (loginMode() !== 'password') throw new NotFoundError('Route');
}

const SIGN_OUT: Readonly<Record<LoginMode, string | undefined>> = { conta: '/api/conta/sair', password: '/api/auth/sign-out', off: undefined };

/** Para onde vai o "Sign out" (um POST de formulário), ou `undefined`: não há saída. */
export function signOutPath(): string | undefined {
  return SIGN_OUT[loginMode()];
}
