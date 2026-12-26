/**
 * OS AVISOS DE TERCEIROS (`scripts/third-party-notices.ts`, 26/12/2026): um pacote sem licença para a montagem e diz o
 * nome; o texto que falta vem de `licenses/extra/`; um texto de licença mexido é erro; e o painel mostra o arquivo sem login.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { parseArgs } from '../agent/config';
import { alpinePackages, installedIn, licenseIds, loadExtras, matches, noticeOf, ownLicense, packageFolder, render, type Extras } from '../scripts/third-party-notices';
import { GET } from '../src/app/third-party-notices.txt/route';

const MIT = 'Permission is hereby granted, free of charge, to any person';
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rende-notices-test-'));
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

function put(file: string, text: string): void {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
}

function extras(files: Record<string, { text: string; for: string[]; sha256?: string }>): Extras {
  const list = Object.entries(files).map(([file, { text, sha256, ...rest }]) => {
    put(`extra/${file}`, text);
    return { file, source: 'https://example.com', for: rest.for, sha256: sha256 ?? createHash('sha256').update(text).digest('hex') };
  });
  put('extra/sources.json', JSON.stringify(list));
  return loadExtras(join(dir, 'extra'));
}

function check(using: Extras): { missing: string[]; texts: Record<string, readonly string[]> } {
  const missing: string[] = [];
  const notices = installedIn(join(dir, 'node_modules'), missing).map((found) => noticeOf(found, found, using, missing));
  return { missing, texts: Object.fromEntries(notices.map(({ name, texts }) => [name, texts])) };
}

describe('the third-party notices', () => {
  it('names each package without a license text, also inside another package', () => {
    put('node_modules/good/package.json', '{"name":"good","version":"1.0.0","license":"MIT"}');
    put('node_modules/good/LICENSE', MIT);
    put('node_modules/good/node_modules/@a/bad/package.json', '{"name":"@a/bad","version":"2.0.0","license":"MIT"}');
    put('node_modules/good/node_modules/@a/bad/README.md', '# bad\n\n## License\n\nMIT');
    put('node_modules/onlynotice/package.json', '{"name":"onlynotice","version":"3.0.0","license":"Apache-2.0"}');
    put('node_modules/onlynotice/NOTICE', 'Something');
    put('node_modules/nameless/index.js', '');
    const { missing, texts } = check(extras({}));
    expect(missing).toHaveLength(3);
    expect(missing).toEqual(expect.arrayContaining(['@a/bad@2.0.0 (MIT)', 'onlynotice@3.0.0 (Apache-2.0)', `${dir}/node_modules/nameless (it has no package.json)`]));
    expect(texts['good']).toEqual([MIT]);
  });

  it('takes the text from the README or from licenses/extra, and does not mind an extra that nothing uses', () => {
    put('node_modules/readme/package.json', '{"name":"readme","version":"1.0.0"}');
    put('node_modules/readme/README.md', `# readme\n\n## License\n\n${MIT}`);
    put('node_modules/@b/linux-x64/package.json', '{"name":"@b/linux-x64","version":"1.0.0"}');
    const { missing, texts } = check(extras({ 'b.txt': { text: 'The license of b', for: ['@b/linux-*'] }, 'unused.txt': { text: 'x', for: ['lucide-react'] } }));
    expect(missing).toEqual([]);
    expect(texts).toEqual({ readme: [`## License\n\n${MIT}`], '@b/linux-x64': ['The license of b'] });
  });

  it('refuses a license text that somebody changed', () => {
    expect(() => extras({ 'a.txt': { text: 'changed', for: ['a'], sha256: '0'.repeat(64) } })).toThrow('licenses/extra/a.txt is not the text we downloaded');
  });

  it('has the real texts as they were downloaded, and the ones of the version of Bun in the Dockerfile', () => {
    const real = loadExtras('licenses/extra');
    const version = /^ARG BUN_VERSION=(.+)$/mu.exec(readFileSync('Dockerfile', 'utf8'))?.[1] ?? '';
    expect(real.textsFor('bun', version).map(({ text }) => text).join('\n')).toContain('Bun statically links JavaScriptCore');
    expect(real.textsFor('bun', '1.4.3')).toEqual([]);
  });

  it('finds the package of a file in a source map', () => {
    expect(packageFolder('../../../node_modules/%40heroui/react/dist/a.js')).toBe('node_modules/@heroui/react');
    expect(packageFolder('node_modules/a/node_modules/b/x.js')).toBe('node_modules/a/node_modules/b');
    expect(packageFolder('[project]/src/lib/a.ts')).toBeNull();
    expect(matches('@aws-sdk/*', '@aws-sdk/core')).toBe(true);
    expect(matches('next', 'next-auth')).toBe(false);
  });

  it('reads the packages of Alpine and their licenses', () => {
    expect(alpinePackages('C:Q1\nP:busybox\nV:1.37.0-r31\nL:GPL-2.0-only\no:busybox\nc:abc\n\nP:zlib\nV:1\nL:Zlib\n')).toEqual([
      { name: 'busybox', version: '1.37.0-r31', license: 'GPL-2.0-only', origin: 'busybox', commit: 'abc' },
      { name: 'zlib', version: '1', license: 'Zlib', origin: '', commit: '' },
    ]);
    expect(licenseIds('(MIT OR Apache-2.0) AND GPL-2.0-or-later WITH GCC-exception-3.1')).toEqual(['MIT', 'Apache-2.0', 'GPL-2.0-or-later', 'GCC-exception-3.1']);
  });

  it('writes an equal text only once, with everyone who uses it', () => {
    const notice = { version: '1', license: 'MIT', where: '', texts: [MIT] };
    const text = render({ title: 'a test', version: '1.0.0', highlights: [], groups: [{ title: 'npm packages', notices: [{ name: 'a', ...notice }, { name: 'b', ...notice }] }], own: '', append: null });
    expect(text.split(MIT)).toHaveLength(2);
    expect(text).toContain('[1] a 1, b 1');
  });

  it('stops when Rende says its license but a license file is missing', () => {
    put('package.json', '{"license":"AGPL-3.0-only"}');
    put('LICENSE', 'AGPL');
    expect(() => ownLicense(dir)).toThrow('c4d/LICENSE, blender/LICENSE');
    put('c4d/LICENSE', 'one');
    put('blender/LICENSE', 'two');
    expect(ownLicense(dir)).toContain('AGPL-3.0-only');
  });

  it('is what rende-agent --licenses prints', () => {
    expect(parseArgs(['--licenses']).command).toBe('licenses');
  });

  it('is in the panel, and the panel says so when the file is not there', async () => {
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(dir);
    const without = await GET();
    expect(without.status).toBe(404);
    expect(await without.text()).toContain('no notices file');
    put('THIRD-PARTY-NOTICES.txt', 'Sébastien');
    const response = await GET();
    expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(await response.text()).toBe('Sébastien');
    cwd.mockRestore();
  });
});
