/**
 * OS AVISOS DE LICENÇA ABREM SEM LOGIN (26/12/2026): `/source` leva ao código da versão que está no ar, ou ao endereço de
 * quem mudou o Rende; o `/third-party-notices.txt` também passa pela porta.
 */
import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import proxy from '@/proxy';

const REPOSITORY = 'https://github.com/boldo-ag/rende';

async function sourceOf(version: string, own: string): Promise<string | null> {
  vi.resetModules();
  vi.stubEnv('RENDE_VERSION', version);
  vi.stubEnv('RENDE_SOURCE_URL', own);
  const { GET } = await import('@/app/source/route');
  return GET().headers.get('Location');
}

afterEach(() => vi.unstubAllEnvs());

describe('the source code of this Rende', () => {
  it('goes to the tag of the version, or to the address of who changed it', async () => {
    expect(await sourceOf('1.2.3', '')).toBe(`${REPOSITORY}/tree/v1.2.3`);
    expect(await sourceOf('1.2.3-rc.1', '')).toBe(`${REPOSITORY}/tree/v1.2.3-rc.1`);
    expect(await sourceOf('dev', '')).toBe(REPOSITORY);
    expect(await sourceOf('1.2.3', 'https://git.example.com/our-rende')).toBe('https://git.example.com/our-rende');
    expect(await sourceOf('1.2.3', 'javascript:alert(1)')).toBe(`${REPOSITORY}/tree/v1.2.3`);
  });

  it('opens without a login, like the licenses of other programs', () => {
    const goesThrough = (path: string) => proxy(new NextRequest(`https://render.example.com${path}`)).headers.get('location') === null;
    expect(['/source', '/third-party-notices.txt', '/jobs'].map(goesThrough)).toEqual([true, true, false]);
  });
});
