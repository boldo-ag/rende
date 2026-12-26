/**
 * O MOTOR DO UPSCALE (marco 10, notas internas): o upscayl-bin oficial (NCNN + Vulkan, o
 * motor do app Upscayl) e o modelo Remacri — o mesmo "AI Render" da farm antiga, que o time compilava
 * à mão para o Windows. Desde dez/2025 o projeto publica o executável pronto para os três sistemas.
 *
 * NA PRIMEIRA TAREFA DE UPSCALE, o agente baixa o zip do sistema dele e os dois arquivos do modelo, com
 * a VERSÃO FIXA e o SHA-256 conferido (os números ficam aqui no código: um arquivo trocado no GitHub
 * não entra), para `<workDir>/upscayl/<versão>/`. As outras tarefas usam o que já está lá.
 *
 *   Windows   o driver da NVIDIA já traz o Vulkan;
 *   Linux     precisa do `libvulkan1` (o script de instalação põe);
 *   macOS     tira a quarentena (`xattr`); no Apple Silicon roda pelo MoltenVK, que vem no binário.
 */

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { UpscaleModel } from '../src/lib/agent/protocol';

import type { Platform } from './config';
import { downloadToFile } from './transfer';
import { extractZip } from './unzip';

/** A versão do upscayl-bin (o release `20251207-174704`, de 07/12/2025). */
export const UPSCAYL_VERSION = '20251207-174704';
const RELEASE_URL = `https://github.com/upscayl/upscayl-ncnn/releases/download/${UPSCAYL_VERSION}`;

/** Os modelos do Upscayl, presos num commit (o `main` pode mudar). */
const MODELS_COMMIT = '6cfaf45b2aae2847cba4f2313b57ca20a0ddd79c';
const MODELS_URL = `https://raw.githubusercontent.com/upscayl/upscayl/${MODELS_COMMIT}/resources/models`;

interface Build {
  readonly zip: string;
  readonly sha256: string;
  /** O executável dentro do zip. */
  readonly binary: string;
}

/** O zip de cada sistema, com o SHA-256 calculado em 15/10/2026. */
export const UPSCAYL_BUILDS: Readonly<Record<Platform, Build>> = {
  win32: {
    zip: `upscayl-bin-${UPSCAYL_VERSION}-windows.zip`,
    sha256: '1f0f65c5d2ade866555e2ac467d35952c35a47080a4060fe56a1ab028f67258a',
    binary: `upscayl-bin-${UPSCAYL_VERSION}-windows/upscayl-bin.exe`,
  },
  linux: {
    zip: `upscayl-bin-${UPSCAYL_VERSION}-linux.zip`,
    sha256: 'a9fab3c770b62f2b7a35d8d6d61eb4e8b3aef79128b665c919d080b85a2292f2',
    binary: `upscayl-bin-${UPSCAYL_VERSION}-linux/upscayl-bin`,
  },
  darwin: {
    zip: `upscayl-bin-${UPSCAYL_VERSION}-macos.zip`,
    sha256: '277419791281a56eae0c739c70120b974d7267cf7c2de8e86dc09798d4b314db',
    binary: `upscayl-bin-${UPSCAYL_VERSION}-macos/upscayl-bin`,
  },
};

/** Os dois arquivos de cada modelo (NCNN), com o SHA-256. */
export const UPSCALE_MODEL_FILES: Readonly<Record<UpscaleModel, { readonly param: string; readonly bin: string }>> = {
  'remacri-4x': {
    param: '859ecba5b3592ecf3e76c93bed65e9f627b5236dd696aae5a84ecf8c93ab65ce',
    bin: 'a43be595c0d743314c30b50fe7ef188be0c61cc55c46ce81adb79ba4b3c3fb7a',
  },
};

/** O motor pronto: o executável e a pasta dos modelos. */
export interface UpscaylEngine {
  readonly binary: string;
  readonly modelsDir: string;
}

/** O motor não veio (download, conferência, zip): a tarefa falha com a frase. */
export class UpscaylError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UpscaylError';
  }
}

export interface EngineOptions {
  readonly workDir: string;
  readonly platform: Platform;
  readonly model: UpscaleModel;
  readonly signal?: AbortSignal;
  readonly fetch?: typeof fetch;
  /** De onde baixar (os testes apontam para um servidor local). */
  readonly releaseUrl?: string;
  readonly modelsUrl?: string;
  /** Os SHA-256 esperados (os testes trocam). */
  readonly builds?: Readonly<Record<Platform, Build>>;
  readonly modelFiles?: Readonly<Record<string, { readonly param: string; readonly bin: string }>>;
  readonly log?: (line: string) => void;
}

/** Onde o driver da NVIDIA diz ao Vulkan que existe (o pacote do Ubuntu; o instalador da NVIDIA). */
const NVIDIA_ICDS: readonly string[] = ['/usr/share/vulkan/icd.d/nvidia_icd.json', '/etc/vulkan/icd.d/nvidia_icd.json'];

/**
 * SÓ AS PLACAS DA NVIDIA na lista do Vulkan (Linux). O Ubuntu traz também um "aparelho" que é o
 * processador (`llvmpipe`), e a ordem muda de um boot para outro: em 24/12/2026 ele era o número 1 na
 * TOWER-01, e o `-g 1` levou o upscale para o processador (40 min sem acabar o que a placa faz em
 * 45 s). Sem o arquivo da NVIDIA, nada muda.
 */
export async function vulkanEnv(platform: Platform, icds: readonly string[] = NVIDIA_ICDS): Promise<Record<string, string>> {
  if (platform !== 'linux') return {};
  for (const icd of icds) if (await exists(icd)) return { VK_ICD_FILENAMES: icd, VK_DRIVER_FILES: icd };
  return {};
}

/** O SHA-256 de um arquivo, em hex. */
export async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

/** Baixa e confere um arquivo; o que não bate com o SHA-256 sai e a tarefa falha. */
async function fetchChecked(url: string, target: string, sha256: string, options: EngineOptions): Promise<void> {
  try {
    await downloadToFile(url, target, { expectedBytes: null, ...(options.signal === undefined ? {} : { signal: options.signal }), ...(options.fetch === undefined ? {} : { fetch: options.fetch }) });
  } catch (error) {
    throw new UpscaylError(`Could not download the upscaler (${url.split('/').pop() ?? url}): ${error instanceof Error ? error.message : String(error)}`);
  }
  const got = await sha256File(target);
  if (got !== sha256) {
    await rm(target, { force: true });
    throw new UpscaylError(`The upscaler file ${url.split('/').pop() ?? url} does not match its checksum (got ${got.slice(0, 12)}…, expected ${sha256.slice(0, 12)}…).`);
  }
}

/** Tira a quarentena do macOS (o Gatekeeper barraria o binário baixado). Sem `xattr`, segue. */
function unquarantine(dir: string): Promise<void> {
  return new Promise((resolve) => {
    execFile('xattr', ['-dr', 'com.apple.quarantine', dir], { timeout: 30_000 }, () => resolve());
  });
}

/** As instalações em andamento neste agente (duas pistas pedindo o motor ao mesmo tempo esperam uma). */
const installing = new Map<string, Promise<UpscaylEngine>>();

/** O motor do upscale, baixado e conferido na primeira vez (`<workDir>/upscayl/<versão>/`). */
export function ensureUpscayl(options: EngineOptions): Promise<UpscaylEngine> {
  const dir = join(options.workDir, 'upscayl', UPSCAYL_VERSION);
  const key = `${dir}\n${options.model}`;
  const pending = installing.get(key);
  if (pending !== undefined) return pending;
  const work = install(dir, options).finally(() => installing.delete(key));
  installing.set(key, work);
  return work;
}

async function install(dir: string, options: EngineOptions): Promise<UpscaylEngine> {
  const build = (options.builds ?? UPSCAYL_BUILDS)[options.platform];
  const files = (options.modelFiles ?? UPSCALE_MODEL_FILES)[options.model];
  if (files === undefined) throw new UpscaylError(`This agent does not know the upscale model ${options.model}.`);
  const binary = join(dir, ...build.binary.split('/'));
  const modelsDir = join(dir, 'models');
  const ready = join(dir, `.ready-${options.model}`);
  if ((await exists(ready)) && (await exists(binary))) return { binary, modelsDir };

  // O executável: baixa, confere, extrai numa pasta à parte e só então põe no lugar.
  if (!(await exists(binary))) {
    const staging = `${dir}.partial-${process.pid}`;
    await rm(staging, { recursive: true, force: true });
    await mkdir(staging, { recursive: true });
    try {
      options.log?.(`downloading the upscaler (upscayl-bin ${UPSCAYL_VERSION})`);
      const zip = join(staging, build.zip);
      await fetchChecked(`${options.releaseUrl ?? RELEASE_URL}/${build.zip}`, zip, build.sha256, options);
      await extractZip(zip, staging);
      await rm(zip, { force: true });
      const staged = join(staging, ...build.binary.split('/'));
      if (!(await exists(staged))) throw new UpscaylError(`The upscaler zip has no ${build.binary}.`);
      if (options.platform !== 'win32') await chmod(staged, 0o755);
      if (options.platform === 'darwin') await unquarantine(staging);
      await rm(dir, { recursive: true, force: true });
      await mkdir(join(dir, '..'), { recursive: true });
      await rename(staging, dir);
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }

  // O modelo: os dois arquivos, conferidos.
  await mkdir(modelsDir, { recursive: true });
  for (const [ext, sha] of [
    ['param', files.param],
    ['bin', files.bin],
  ] as const) {
    const target = join(modelsDir, `${options.model}.${ext}`);
    if ((await exists(target)) && (await sha256File(target)) === sha) continue;
    options.log?.(`downloading the upscale model (${options.model}.${ext})`);
    const partial = `${target}.partial`;
    await rm(partial, { force: true });
    await fetchChecked(`${options.modelsUrl ?? MODELS_URL}/${options.model}.${ext}`, partial, sha, options);
    await rename(partial, target);
  }
  await writeFile(ready, `${new Date().toISOString()}\n`);
  return { binary, modelsDir };
}
