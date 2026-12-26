/**
 * A CONFERÊNCIA DE UMA RECEITA (20/12/2026, notas internas) — o `validate_recipe`.
 *
 * Recebe o texto YAML e diz, sem salvar nem rodar nada:
 *   - ERROS: o que impede a receita de funcionar (o YAML quebrado, um campo que falta, um padrão do log que
 *     não compila, uma lacuna que não existe ou que não cabe naquele campo);
 *   - AVISOS: o que funciona, mas faz falta (sem barra de progresso, sem instalação na nuvem…).
 *
 * Cada problema vem com o caminho do campo (`render.command[3]`) e, quando dá, a linha do arquivo: quem
 * conserta é muitas vezes o Claude da pessoa, pelo MCP, e às vezes a própria pessoa no editor.
 *
 * É puro: nada de banco, rede ou disco. O catálogo (as receitas que já existem) entra por parâmetro.
 */

import { isMap, isScalar, isSeq, LineCounter, parseDocument, type Document } from 'yaml';

import { ADAPTER_SCENES, PLACEHOLDERS, recipeSchema, type Placeholder, type Recipe, type RecipeAdapter } from './schema';

/** O tamanho máximo do arquivo da receita. */
export const MAX_RECIPE_BYTES = 64 * 1024;

/** Os scripts de instalação que vêm com o Rende (`install.linux: builtin:<nome>`). */
export const BUILTIN_INSTALLS = ['c4d-2026.4+redshift-2026.9.0'] as const;

export interface RecipeIssue {
  /** O caminho do campo, como `render.command[3]`; vazio quando é o arquivo inteiro. */
  readonly path: string;
  readonly message: string;
  /** A linha no arquivo (1 é a primeira), quando dá para achar. */
  readonly line?: number;
}

export interface RecipeValidation {
  readonly ok: boolean;
  /** A receita lida (com os padrões preenchidos), quando não tem erro. */
  readonly recipe: Recipe | null;
  readonly errors: readonly RecipeIssue[];
  readonly warnings: readonly RecipeIssue[];
}

/** O que já existe no Rende, para conferir a versão. */
export interface RecipeCatalogEntry {
  readonly version: number;
  readonly adapter: RecipeAdapter;
}

export interface ValidateOptions {
  readonly catalog?: ReadonlyMap<string, RecipeCatalogEntry>;
}

type PathPart = string | number;

function pathText(path: readonly PathPart[]): string {
  let out = '';
  for (const part of path) out += typeof part === 'number' ? `[${part}]` : out === '' ? part : `.${part}`;
  return out;
}

/** A linha do campo no YAML (o nó mais fundo que existe no caminho). */
function lineOf(doc: Document, counter: LineCounter, path: readonly PathPart[]): number | undefined {
  for (let size = path.length; size >= 0; size--) {
    const node = size === 0 ? doc.contents : doc.getIn(path.slice(0, size), true);
    if ((isScalar(node) || isMap(node) || isSeq(node)) && node.range) return counter.linePos(node.range[0]).line;
  }
  return undefined;
}

/** Quantos grupos de captura o padrão tem; `null` quando não compila. */
function groupsOf(source: string): number | null {
  try {
    const match = new RegExp(`${source}|`, 'u').exec('');
    return match === null ? 0 : match.length - 1;
  } catch {
    return null;
  }
}

/** As lacunas de um texto (`{{` e `}}` são chaves de verdade, não lacunas). */
export function placeholdersIn(value: string): string[] {
  const clean = value.replaceAll('{{', '').replaceAll('}}', '');
  return [...clean.matchAll(/\{([^{}]*)\}/gu)].map((match) => match[1] ?? '');
}

const KNOWN = new Set<string>(PLACEHOLDERS);

/** Um item de comando: um argumento, ou um grupo que só entra com todas as lacunas cheias. */
type CommandItem = string | readonly string[];

/** Os argumentos de um comando, com os grupos abertos. */
export function flatArgs(command: readonly CommandItem[]): string[] {
  return command.flatMap((item) => (typeof item === 'string' ? [item] : [...item]));
}

/** Um caminho de executável: absoluto (`/opt/x`, `C:/x`) ou só o nome, procurado no PATH. */
function isUsableExecutable(value: string): boolean {
  if (!/[\\/]/u.test(value)) return true;
  return value.startsWith('/') || /^[A-Za-z]:[\\/]/u.test(value);
}

export function validateRecipe(source: string, options: ValidateOptions = {}): RecipeValidation {
  const errors: RecipeIssue[] = [];
  const warnings: RecipeIssue[] = [];

  if (Buffer.byteLength(source, 'utf8') > MAX_RECIPE_BYTES) {
    return { ok: false, recipe: null, errors: [{ path: '', message: `The recipe is larger than ${MAX_RECIPE_BYTES / 1024} KB.` }], warnings };
  }

  const counter = new LineCounter();
  const doc = parseDocument(source, { lineCounter: counter, uniqueKeys: true, prettyErrors: false });
  if (doc.errors.length > 0) {
    for (const error of doc.errors.slice(0, 10)) {
      const line = counter.linePos(error.pos[0]).line;
      errors.push({ path: '', line, message: `This is not valid YAML: ${error.message.split('\n')[0] ?? error.message}` });
    }
    return { ok: false, recipe: null, errors, warnings };
  }

  let data: unknown;
  try {
    data = doc.toJS({ maxAliasCount: 20 });
  } catch (error) {
    return { ok: false, recipe: null, errors: [{ path: '', message: `This is not valid YAML: ${error instanceof Error ? error.message : String(error)}` }], warnings };
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, recipe: null, errors: [{ path: '', message: 'A recipe is a list of fields (id, name, version, adapter, render, log…), not a single value.' }], warnings };
  }

  const issue = (list: RecipeIssue[], path: readonly PathPart[], message: string) => {
    const line = lineOf(doc, counter, path);
    list.push(line === undefined ? { path: pathText(path), message } : { path: pathText(path), message, line });
  };

  const parsed = recipeSchema.safeParse(data);
  if (!parsed.success) {
    for (const zodIssue of parsed.error.issues) {
      const path = zodIssue.path.filter((part): part is PathPart => typeof part === 'string' || typeof part === 'number');
      const message =
        zodIssue.code === 'unrecognized_keys'
          ? `Unknown field${zodIssue.keys.length > 1 ? 's' : ''}: ${zodIssue.keys.join(', ')}. Check the spelling.`
          : zodIssue.code === 'invalid_type' && zodIssue.message.includes('received undefined')
            ? 'This field is required.'
            : zodIssue.message;
      issue(errors, path, message);
    }
    return { ok: false, recipe: null, errors, warnings };
  }

  const recipe = parsed.data;
  const error = (path: readonly PathPart[], message: string) => issue(errors, path, message);
  const warn = (path: readonly PathPart[], message: string) => issue(warnings, path, message);
  const usesC4d = recipe.adapter === 'c4d';

  // ── O adaptador ──────────────────────────────────────────────────────────────
  if (recipe.adapter === 'command' && recipe.scene === undefined) error(['scene'], 'The command adapter needs scene: the file extensions of the scenes it renders, like [".usd", ".usda"].');
  if (recipe.adapter !== 'command' && recipe.scene !== undefined && recipe.scene.some((ext) => !ADAPTER_SCENES[recipe.adapter].includes(ext))) error(['scene'], `The ${recipe.adapter} adapter reads ${ADAPTER_SCENES[recipe.adapter].join(', ')} scenes only.`);
  if (recipe.adapter === 'c4d') {
    if (recipe.render.command !== undefined) error(['render', 'command'], 'The c4d adapter builds the Cinema 4D command line itself: remove render.command and put extra arguments in render.extra_args.');
  } else {
    if (recipe.render.command === undefined) error(['render'], `The ${recipe.adapter} adapter needs render.command: the command that renders one frame, as a list, like ["{exe}", "-b", "{scene}", "-f", "{frame}"].`);
    if (recipe.render.extra_args !== undefined) error(['render', 'extra_args'], 'render.extra_args is only for the c4d adapter: put the arguments in render.command.');
    if (recipe.outputs === undefined) error([], `The ${recipe.adapter} adapter needs outputs: where the frames land, like "{out_dir}/{out_base}*.png".`);
    const exes = recipe.detect.executable;
    if (exes === undefined || Object.keys(exes).length === 0) error(['detect'], `The ${recipe.adapter} adapter needs detect.executable: where the program is on each system (linux, win32, darwin).`);
  }

  if (recipe.license?.kind === 'maxon' && recipe.adapter !== 'c4d') error(['license'], 'The Maxon license only works with the c4d adapter.');

  // ── O executável ─────────────────────────────────────────────────────────────
  for (const [platform, list] of Object.entries(recipe.detect.executable ?? {})) {
    (list ?? []).forEach((value, index) => {
      if (placeholdersIn(value).length > 0) error(['detect', 'executable', platform, index], 'A program path cannot have placeholders.');
      else if (!isUsableExecutable(value)) error(['detect', 'executable', platform, index], `"${value}" is a relative path: use a full path (/opt/blender/blender, C:/Program Files/…) or just the program name, to look it up in the PATH.`);
    });
  }

  // ── A versão ─────────────────────────────────────────────────────────────────
  const version = recipe.detect.version;
  if (version !== undefined) {
    if (version.command !== undefined && version.match === undefined) error(['detect', 'version'], 'detect.version.command needs detect.version.match: the pattern that finds the version in what the command prints.');
    if (version.match !== undefined && version.command === undefined) error(['detect', 'version'], 'detect.version.match needs detect.version.command: the command that prints the version.');
    if (version.pin === true && version.command === undefined && version.env === undefined && version.log === undefined) error(['detect', 'version', 'pin'], 'pin needs a way to read the version: command + match, env or log.');
  } else {
    warn(['detect'], 'No detect.version: machines will not say which version they have, and one job may mix two versions of the renderer.');
  }

  // ── Os padrões do log ────────────────────────────────────────────────────────
  const checkPattern = (path: readonly PathPart[], source: string | undefined, groups: readonly number[], what: string) => {
    if (source === undefined) return;
    const count = groupsOf(source);
    if (count === null) error(path, `This pattern is not a valid regular expression. If you meant the literal text, put a \\ before ( ) [ ] . * + ? (like "Saved \\(PNG\\)").`);
    else if (!groups.includes(count)) error(path, `${what} (this one has ${count}).`);
  };
  checkPattern(['detect', 'version', 'match'], version?.match, [1, 2, 3, 4], 'This pattern needs a group ( ) around the version');
  checkPattern(['detect', 'version', 'log'], version?.log, [1, 2, 3, 4], 'This pattern needs a group ( ) around the version');
  checkPattern(['log', 'frame_started'], recipe.log.frame_started, [1], 'This pattern needs exactly one group ( ) around the frame number, like "Fra:(\\d+)"');
  checkPattern(['log', 'progress'], recipe.log.progress, [1, 2], 'This pattern needs one group (the percent) or two (done and total), like "Sample (\\d+)/(\\d+)"');
  checkPattern(['log', 'frame_done'], recipe.log.frame_done, [0, 1], 'This pattern takes at most one group ( ), for the seconds');

  if (recipe.log.progress === undefined) warn(['log'], 'No log.progress: the frame shows no progress bar.');
  if (recipe.log.frame_started === undefined && recipe.log.progress === undefined) warn(['log'], 'No log.frame_started and no log.progress: the Rende only hears from the machine when a frame ends, and a long frame can look stuck.');
  if (recipe.log.error === undefined || recipe.log.error.length === 0) warn(['log'], 'No log.error: a broken render is only noticed when the program exits.');
  if (recipe.license !== undefined && (recipe.log.no_license === undefined || recipe.log.no_license.length === 0)) warn(['log'], 'The recipe has a license but no log.no_license: a machine without a license fails every frame instead of giving the task back.');

  // ── As lacunas, campo por campo ──────────────────────────────────────────────
  const base: Placeholder[] = ['exe', 'scene', 'frame', 'start', 'end', 'step', 'take', 'out_dir', 'out_base', 'work_dir', 'gpus'];
  const renderAllowed = new Set<Placeholder>([...base, ...(usesC4d ? (['c4d_dir', 'c4dpy'] as const) : [])]);
  const hints: Partial<Record<Placeholder, string>> = {
    gpu: 'it is only for render.gpu_args (repeated for each GPU): use {gpus} for the list',
    c4d_dir: 'it only exists with the c4d adapter',
    c4dpy: 'it only exists with the c4d adapter',
  };
  const checkPlaceholders = (path: readonly PathPart[], value: string, allowed: ReadonlySet<Placeholder>) => {
    for (const name of placeholdersIn(value)) {
      if (!KNOWN.has(name)) error(path, `Unknown placeholder {${name}}. The placeholders are: ${PLACEHOLDERS.map((p) => `{${p}}`).join(' ')}. For a real brace, write {{ or }}.`);
      else if (!allowed.has(name as Placeholder)) error(path, `{${name}} cannot be used here: ${hints[name as Placeholder] ?? `here you can use ${[...allowed].map((p) => `{${p}}`).join(' ')}`}.`);
    }
  };
  const eachArg = (path: readonly PathPart[], list: readonly CommandItem[] | undefined, allowed: ReadonlySet<Placeholder>) =>
    list?.forEach((item, index) => {
      if (typeof item === 'string') {
        checkPlaceholders([...path, index], item, allowed);
        if (placeholdersIn(item).includes('take')) warn([...path, index], '{take} is empty when the job has no take: put it in a group with its flag, like ["--take", "{take}"], and the group is left out.');
      } else item.forEach((value, inner) => checkPlaceholders([...path, index, inner], value, allowed));
    });
  const eachEnv = (path: readonly PathPart[], env: Readonly<Record<string, string>> | undefined, allowed: ReadonlySet<Placeholder>) => {
    for (const [key, value] of Object.entries(env ?? {})) checkPlaceholders([...path, key], value, allowed);
  };

  eachArg(['detect', 'version', 'command'], version?.command, new Set<Placeholder>(['exe']));
  eachArg(['render', 'command'], recipe.render.command, renderAllowed);
  eachArg(['render', 'extra_args'], recipe.render.extra_args, renderAllowed);
  eachArg(['render', 'gpu_args'], recipe.render.gpu_args, new Set<Placeholder>(['gpu']));
  eachEnv(['render', 'env'], recipe.render.env, renderAllowed);
  if (recipe.outputs !== undefined) checkPlaceholders(['outputs'], recipe.outputs, new Set<Placeholder>(['out_dir', 'out_base']));

  if (recipe.render.gpu_args !== undefined && !recipe.render.gpu_args.some((value) => placeholdersIn(value).includes('gpu'))) error(['render', 'gpu_args'], 'render.gpu_args needs {gpu}: it is repeated once for each GPU of the lane, like ["-redshift-gpu", "{gpu}"].');
  const renderArgs = recipe.render.command === undefined ? undefined : flatArgs(recipe.render.command);
  const renderUses = (name: Placeholder) => renderArgs?.some((value) => placeholdersIn(value).includes(name)) ?? false;
  if (renderArgs !== undefined && !renderUses('frame') && !(renderUses('start') && renderUses('end'))) error(['render', 'command'], 'render.command needs {frame} (one frame per task) or {start} {end} {step} (every frame of the task at once): without them, every task renders the same frame.');
  if (renderUses('start') !== renderUses('end')) error(['render', 'command'], 'render.command uses {start} and {end} together: the first and the last frame of the task.');
  if (renderArgs !== undefined && !renderArgs.some((value) => placeholdersIn(value).includes('scene'))) error(['render', 'command'], 'render.command needs {scene}: the file to render.');
  if (recipe.outputs !== undefined && !recipe.outputs.startsWith('{out_dir}/')) error(['outputs'], 'outputs must start with {out_dir}/: the Rende only uploads frames from the job folder.');

  // ── A nuvem ──────────────────────────────────────────────────────────────────
  const install = recipe.install?.linux;
  if (install === undefined) warn([], 'No install.linux: this renderer will not show up when you turn on a cloud machine. It still runs on machines where it is installed.');
  else if (install.startsWith('builtin:') && !(BUILTIN_INSTALLS as readonly string[]).includes(install.slice('builtin:'.length))) {
    error(['install', 'linux'], `There is no built-in install "${install.slice('builtin:'.length)}". The built-in ones are: ${BUILTIN_INSTALLS.join(', ')}.`);
  }

  // ── O que já existe ──────────────────────────────────────────────────────────
  const existing = options.catalog?.get(recipe.id);
  if (existing !== undefined && existing.version >= recipe.version) warn(['version'], `This Rende already has "${recipe.id}" version ${existing.version}: to save a change, use version ${existing.version + 1}.`);

  return { ok: errors.length === 0, recipe: errors.length === 0 ? recipe : null, errors, warnings };
}
