/** A tag de uma versão (etapa 9a): o painel, o agente e a tag têm o mesmo número. */
import { describe, expect, it } from 'vitest';

import { releaseOf, repositoryVersions } from '../scripts/release-version';

const SAME = { 'package.json': '0.28.0', 'agent/version.ts': '0.28.0' };

describe('the version of a release', () => {
  it('has one number everywhere in the repository', () => {
    expect(new Set(Object.values(repositoryVersions(process.cwd()))).size).toBe(1);
  });

  it('reads a normal version and a test version', () => {
    expect(releaseOf('v0.28.0', SAME)).toEqual({ version: '0.28.0', prerelease: false });
    expect(releaseOf('v0.28.0-teste.1', { 'package.json': '0.28.0-teste.1' })).toEqual({ version: '0.28.0-teste.1', prerelease: true });
  });

  it('refuses a tag that does not match, and says where', () => {
    expect(() => releaseOf('v0.28.0', { ...SAME, 'agent/version.ts': '0.27.2' })).toThrow('agent/version.ts says 0.27.2');
  });

  it.each(['', '0.28.0', 'v0.28', 'v0.28.0 ', 'v0.28.0-', 'v0.28.0;id'])('refuses %j, which is not a version tag', (tag) => {
    expect(() => releaseOf(tag, SAME)).toThrow('not a version tag');
  });
});
