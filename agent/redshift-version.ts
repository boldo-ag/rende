/**
 * A VERSÃO DO REDSHIFT DESTA MÁQUINA (13/11/2026). O metal da Lagoon SH013 (job #390) piscou porque a VM
 * renderizava com o Redshift 2026.7 e as torres com o 2026.9: o mesmo job, dois Redshifts. Agora o agente diz
 * a versão ao servidor, e um job nunca mistura duas (`claimNextTaskRow`).
 *
 * DE ONDE VEM, nesta ordem:
 *   1. `RENDE_REDSHIFT_VERSION`: a VM da nuvem sabe a versão que instalou (o script do marco 11);
 *   2. o Redshift do Maxon App (Mac e Windows): o plugin aponta o núcleo em `redshift_pathconfig.xml`, e a
 *      primeira linha do `release_notes.txt` do núcleo é a versão (`2026.9.0 (2026.09)`);
 *   3. o console de cada render: o `Commandline` escreve "Redshift Version: 2026.9.0" logo ao abrir. Vale
 *      sobre as outras duas (é o Redshift que de fato renderizou).
 * Sem nenhuma: `null`, e o servidor não restringe a máquina até o primeiro render dizer.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { REDSHIFT_RECIPE } from './recipe';

const VERSION = /^\d{4}\.\d{1,3}\.\d{1,3}$/u;
/** Da receita (20/12/2026): `detect.version.log` e `detect.version.env` de `recipes/c4d-redshift.yaml`. */
const CONSOLE_LINE = new RegExp(REDSHIFT_RECIPE.detect.version?.log ?? '(?!)', 'u');
const VERSION_ENV = REDSHIFT_RECIPE.detect.version?.env ?? 'RENDE_REDSHIFT_VERSION';
const RELEASE_NOTES_FIRST = /^\s*(\d{4}\.\d{1,3}\.\d{1,3})\b/u;
const PATHCONFIG_CORE = /name="REDSHIFT_DEFAULT_COREDATAPATH"\s+value="([^"]+)"/u;

/** "… Redshift Version: 2026.7.0, Jun  2 2026" → `2026.7.0`; outra linha: `null`. */
export function redshiftVersionOf(line: string): string | null {
  return CONSOLE_LINE.exec(line)?.[1] ?? null;
}

/** A versão de `RENDE_REDSHIFT_VERSION`, se tem o formato certo. */
export function versionFromEnv(env: Readonly<Record<string, string | undefined>>): string | null {
  const value = env[VERSION_ENV]?.trim() ?? '';
  return VERSION.test(value) ? value : null;
}

/** Ler arquivo (os testes trocam). `null`: não existe ou não deu. */
export type ReadText = (file: string) => string | null;

const readText: ReadText = (file) => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};

/** O Redshift do Maxon App: o núcleo de `redshift_pathconfig.xml` e a primeira linha das notas dele. */
export function versionFromInstall(c4dDir: string, read: ReadText = readText): string | null {
  const config = read(path.join(c4dDir, 'plugins', 'Redshift', 'redshift_pathconfig.xml'));
  const core = config === null ? null : (PATHCONFIG_CORE.exec(config)?.[1] ?? null);
  if (core === null) return null;
  const notes = read(path.join(core, 'release_notes.txt'));
  return notes === null ? null : (RELEASE_NOTES_FIRST.exec(notes)?.[1] ?? null);
}

/** A versão ao ligar o agente (a 1 e a 2 de cima). */
export function detectRedshiftVersion(env: Readonly<Record<string, string | undefined>>, c4dDir: string | null, read: ReadText = readText): string | null {
  return versionFromEnv(env) ?? (c4dDir === null ? null : versionFromInstall(c4dDir, read));
}

/** A versão que o agente conhece agora: a do começo, trocada pela que o console de um render escrever. */
export class RedshiftVersion {
  constructor(private current: string | null) {}

  get value(): string | null {
    return this.current;
  }

  /** Uma linha do console do `Commandline`. Devolve a versão nova, se ela mudou. */
  see(line: string): string | null {
    const found = redshiftVersionOf(line);
    if (found === null || found === this.current) return null;
    this.current = found;
    return found;
  }
}
