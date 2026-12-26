/**
 * CONFERE A TAG DE UMA VERSÃO antes de publicar (etapa 9a). O painel e o agente têm o mesmo número
 * (notas internas, "As versões"), e a tag `vX.Y.Z` tem que dizer esse número.
 *
 *   npx tsx scripts/release-version.ts v0.28.0      → stdout: `version=0.28.0` e `prerelease=false`
 *
 * O stdout é o formato do `$GITHUB_OUTPUT`. Uma versão de teste (`v0.28.0-teste.1`) sai como `prerelease=true`,
 * e o `.github/workflows/release.yml` não a chama de `latest`.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { AGENT_VERSION } from '../agent/version';

const TAG = /^v(\d+\.\d+\.\d+)(-[0-9a-z]+(?:\.[0-9a-z]+)*)?$/u;

export interface Release {
  readonly version: string;
  readonly prerelease: boolean;
}

/** A versão da tag, ou um erro que diz qual número não bate. */
export function releaseOf(tag: string, versions: Readonly<Record<string, string>>): Release {
  const match = TAG.exec(tag);
  if (match === null) throw new Error(`"${tag}" is not a version tag. Use vX.Y.Z, or vX.Y.Z-teste.1 for a test version.`);
  const version = tag.slice(1);
  const wrong = Object.entries(versions).filter(([, found]) => found !== version);
  if (wrong.length > 0) throw new Error(`The tag says ${version}, but ${wrong.map(([file, found]) => `${file} says ${found}`).join(' and ')}.`);
  return { version, prerelease: match[2] !== undefined };
}

/** O número escrito em cada lugar do repositório. */
export function repositoryVersions(root: string): Readonly<Record<string, string>> {
  const read = (file: string) => JSON.parse(readFileSync(join(root, file), 'utf8')) as { version: string };
  return { 'package.json': read('package.json').version, 'package-lock.json': read('package-lock.json').version, 'agent/version.ts': AGENT_VERSION };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const release = releaseOf(process.argv[2] ?? '', repositoryVersions(process.cwd()));
    process.stdout.write(`version=${release.version}\nprerelease=${String(release.prerelease)}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
