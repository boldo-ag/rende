/**
 * O LIMITE DE TENTATIVAS do login próprio (etapa 8b), em memória: o Rende roda um processo só. Três contas, porque cada
 * uma fecha um buraco da outra: por endereço (um computador testando muita gente), por email e endereço (um testando
 * uma pessoa) e por email (muitos computadores testando uma pessoa; folgada, para ninguém trancar a colega de propósito).
 */

import { RateLimitedError } from '@/lib/errors';
import { createMemoryRateLimiter, type RateLimiter } from '@/lib/mcp/quota';

const MINUTE_MS = 60_000;
const QUARTER_MS = 15 * MINUTE_MS;

interface LoginLimits {
  readonly address: RateLimiter;
  readonly person: RateLimiter;
  readonly email: RateLimiter;
  readonly forgot: RateLimiter;
}

export function createLoginLimits(): LoginLimits {
  return {
    address: createMemoryRateLimiter(40, QUARTER_MS),
    person: createMemoryRateLimiter(10, QUARTER_MS),
    email: createMemoryRateLimiter(100, QUARTER_MS),
    forgot: createMemoryRateLimiter(3, 60 * MINUTE_MS),
  };
}

// No `globalThis`: o Next pode carregar este arquivo mais de uma vez, e uma cota que renasce não é cota.
const shared = globalThis as unknown as { rendeLoginLimits?: LoginLimits };
const limits = (): LoginLimits => (shared.rendeLoginLimits ??= createLoginLimits());

/** Só para os testes. */
export function resetLoginLimits(): void {
  shared.rendeLoginLimits = createLoginLimits();
}

function check(limiter: RateLimiter, key: string, now: Date): void {
  const verdict = limiter.check(key, now);
  if (!verdict.ok) throw new RateLimitedError(verdict.retryAfterSeconds, { hint: `Wait ${Math.ceil(verdict.retryAfterSeconds / 60)} min.` });
}

/** Uma tentativa de senha. */
export function countAttempt(email: string, address: string, now: Date): void {
  check(limits().address, address, now);
  check(limits().person, `${email} ${address}`, now);
  check(limits().email, email, now);
}

/** Um pedido de "Forgot your password?": poucos por email, para ninguém encher a caixa de outra pessoa. */
export function countForgot(email: string, address: string, now: Date): void {
  check(limits().address, address, now);
  check(limits().forgot, email, now);
}
