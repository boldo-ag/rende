/**
 * O LOGIN PRÓPRIO, sem banco (22/12/2026, etapa 8b): qual login vale em cada servidor, a senha guardada, a força dela e
 * para onde se vai depois de entrar.
 */
import { describe, expect, it } from 'vitest';

import { loginMode, requirePasswordLogin } from '@/lib/auth/mode';
import { hashPassword, verifyPassword } from '@/lib/auth/password';
import { passwordProblem, passwordStrength } from '@/lib/auth/password-strength';
import { safeReturn } from '@/lib/auth/sign-in-back';
import { createMemoryRateLimiter } from '@/lib/mcp/quota';

describe('one login per server', () => {
  it('without a CONTA_* it is the password one', () => {
    expect(loginMode({})).toBe('password');
    expect(loginMode({ CONTA_ISSUER: ' ' })).toBe('password');
    expect(() => requirePasswordLogin()).not.toThrow();
  });
});

describe('the stored password', () => {
  it('is salted, carries its cost, and never matches nobody', async () => {
    const [one, two] = await Promise.all([hashPassword('correct horse battery'), hashPassword('correct horse battery')]);
    expect(one).toMatch(/^scrypt\$15\$8\$3\$/u);
    expect(one).not.toBe(two);
    expect(await verifyPassword('correct horse battery', one)).toBe(true);
    expect(await verifyPassword('correct horse batterx', one)).toBe(false);
    expect(await verifyPassword('correct horse battery', null)).toBe(false);
    expect(await verifyPassword('x', 'plain text')).toBe(false);
  });

  it('reads an accent the same from a Mac and from Windows', async () => {
    expect(await verifyPassword('avi\u0061\u0303o azul voando', await hashPassword('avi\u00e3o azul voando'))).toBe(true);
  });
});

describe('the strength', () => {
  it('refuses short, repeated and guessable, and rewards length', () => {
    expect(passwordProblem('short')).toMatch(/at least 10/u);
    expect(passwordProblem('aaaaaaaaaaaa')).toMatch(/different/u);
    expect(passwordProblem('Password123')).toMatch(/easy to guess/u);
    expect(passwordProblem('ana.silva2026', ['ana.silva@example.com'])).toBeNull();
    expect(passwordProblem('silvasilva12', ['ana.silva@example.com'])).toMatch(/different|guess/u);
    expect(passwordStrength('blue otter kite')).toBe('fair');
    expect(passwordStrength('blue otter kite moon')).toBe('strong');
  });
});

describe('where to go after signing in', () => {
  it('never leaves this Rende', () => {
    expect(safeReturn('/jobs/12?tab=log')).toBe('/jobs/12?tab=log');
    for (const bad of [undefined, '', 'https://evil.test', '//evil.test/x', '/\\evil.test', 'javascript:alert(1)']) expect(safeReturn(bad)).toBe('/jobs');
  });
});

describe('the rate limiter', () => {
  it('forgets the keys nobody uses anymore', () => {
    const limiter = createMemoryRateLimiter(1, 1000);
    for (let i = 0; i < 10_001; i += 1) limiter.check(`k${i}`, new Date(0));
    expect(limiter.check('k1', new Date(500)).ok).toBe(false);
    expect(limiter.check('new', new Date(2000)).ok).toBe(true);
    expect(limiter.check('k1', new Date(2000)).ok).toBe(true);
  });
});
