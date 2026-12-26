/**
 * OS AVISOS DE TERCEIROS (26/12/2026): escreve o `THIRD-PARTY-NOTICES.txt` com os programas dos outros que vão dentro
 * de cada coisa que publicamos (a imagem do painel, a do worker e o agente) e o texto da licença de cada um.
 *
 * Não há lista de pacotes aqui: ele LÊ o que está na pasta, no pacote compilado e no Alpine da própria imagem. O texto
 * vem do pacote; o que o pacote não traz vem de `licenses/extra/` (de onde veio cada um: `licenses/README.md`). Se um
 * pacote ficar sem texto, ele lista os nomes e SAI COM ERRO: a imagem não se monta. O conserto é pôr o texto lá.
 *
 *   node scripts/third-party-notices.ts --title <o quê> --out <arquivo> [o que olhar]
 *
 *   --modules <pasta>    um `node_modules` que vai no artefato (pode repetir)
 *   --package <pasta>  um pacote sozinho, fora de um `node_modules` (o yarn da imagem do Node; pode repetir)
 *   --texts <pasta>      o `node_modules` inteiro: o Next copia os pacotes para a imagem sem a licença
 *   --next <pasta>       o projeto montado: o que o Next juntou nos arquivos dele, lido dos mapas em `.next/server`
 *   --metafile <arquivo> o que o Bun juntou no agente (`bun build --metafile`)
 *   --bun <versão>       o Bun que vai dentro do agente
 *   --node               o Node que está rodando isto
 *   --alpine <arquivo>   os programas do Alpine (`/lib/apk/db/installed`)
 *   --fonts <pasta>      as fontes, com um `<Nome>-LICENSE.txt` ao lado
 *   --append <arquivo>   os avisos do agente, para a imagem que o leva dentro
 *
 * Só Node, sem biblioteca nenhuma, e só com tipos que o Node apaga: roda com `node`, com `bun` e com `tsx`.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Um texto que o pacote não traz: o arquivo em `licenses/extra/`, de onde veio e de quem é. */
export interface Extra {
  readonly file: string;
  readonly source: string;
  /** Nomes, com `*`: `@aws-sdk/*`, `apk:musl`, `bun@1.4.2`, `next/dist/compiled/unistore`. */
  readonly for: readonly string[];
  readonly sha256: string;
}

export interface Notice {
  readonly name: string;
  readonly version: string;
  readonly license: string;
  readonly where: string;
  readonly texts: readonly string[];
}

export interface Installed {
  readonly dir: string;
  readonly name: string;
  readonly version: string;
  readonly license: string;
  readonly homepage: string;
}

const LICENSE_FILE = /^(?:licen[cs]es?|copying|unlicense|copyright|mit-license|ofl)(?:[-_.]|$)|\.licen[cs]e(?:\.|$)/iu;
/** Vão junto, mas não são a licença: um NOTICE sozinho não basta. */
const NOTICE_FILE = /^(?:notice|patents|third[-_ ]?party)/iu;
const CODE = /\.(?:[cm]?[jt]sx?|json|map|flow|node|wasm)$/iu;
const NOT_STATED = 'not stated in its package.json';
const README_LICENSE = /^(?:#+[ \t]*)?licen[cs]e\b[\s\S]*/imu;
const REAL_TEXT = /permission is hereby granted|redistribution and use|permission to use, copy/iu;

const clean = (text: string): string => text.replace(/^\uFEFF/u, '').replaceAll('\r\n', '\n').replace(/^\n+|\s+$/gu, '');
const read = (file: string): string => clean(readFileSync(file, 'utf8'));

// ─────────────────────────────── Os pacotes do npm ───────────────────────────────

function describe(dir: string): Installed | null {
  if (!existsSync(join(dir, 'package.json'))) return null;
  const data = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Record<string, unknown>;
  if (typeof data['name'] !== 'string') return null;
  const license = data['license'] ?? data['licenses'];
  const repository = data['repository'] as string | { url?: string } | undefined;
  const url = (typeof repository === 'string' ? repository : repository?.url) ?? data['homepage'];
  return {
    dir,
    name: data['name'],
    version: typeof data['version'] === 'string' ? data['version'] : '',
    license: typeof license === 'string' ? license : license === undefined ? NOT_STATED : JSON.stringify(license),
    homepage: typeof url === 'string' ? url.replace(/^git\+|\.git$/gu, '') : '',
  };
}

/** Tudo que está instalado num `node_modules`, com o que há dentro de cada pacote. `strange`: as pastas que não dizem o nome. */
export function installedIn(modules: string, strange: string[] = []): Installed[] {
  if (!existsSync(modules)) return [];
  const folders = readdirSync(modules)
    .filter((name) => !name.startsWith('.'))
    .flatMap((name) => (name.startsWith('@') ? readdirSync(join(modules, name)).map((inner) => join(modules, name, inner)) : [join(modules, name)]));
  return folders.flatMap((folder) => {
    const found = describe(folder);
    if (found === null) strange.push(`${folder} (it has no package.json)`);
    return [...(found === null ? [] : [found]), ...installedIn(join(folder, 'node_modules'), strange)];
  });
}

/** Os arquivos de licença de um pacote, os das pastas dele também (o Next leva dezenas de pacotes em `dist/compiled`). */
function licenseFiles(dir: string): { file: string; isLicense: boolean; atTop: boolean }[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true }).flatMap((entry) => {
    if (!entry.isFile() || CODE.test(entry.name)) return [];
    const isLicense = LICENSE_FILE.test(entry.name);
    if (!isLicense && !NOTICE_FILE.test(entry.name)) return [];
    const inside = entry.parentPath.slice(dir.length);
    return /[\\/]node_modules(?:[\\/]|$)/u.test(inside) ? [] : [{ file: join(entry.parentPath, entry.name), isLicense, atTop: inside === '' }];
  });
}

export function matches(pattern: string, name: string, version = ''): boolean {
  const expression = pattern.replace(/[.+?^${}()|[\]\\]/gu, '\\$&').replaceAll('*', '.*');
  return new RegExp(`^${expression}$`, 'u').test(name) || (version !== '' && new RegExp(`^${expression}$`, 'u').test(`${name}@${version}`));
}

export interface Extras {
  /** O texto de um arquivo de `licenses/extra/`, ou `null` se ele não existe. */
  text(file: string): string | null;
  textsFor(name: string, version?: string): { text: string; isLicense: boolean }[];
}

/** Lê `licenses/extra/`. Um texto trocado (por nós ou por um script) é erro: licença se copia, não se edita. */
export function loadExtras(folder: string): Extras {
  const list = JSON.parse(readFileSync(join(folder, 'sources.json'), 'utf8')) as Extra[];
  const texts = new Map<string, string>();
  for (const { file, sha256 } of list) {
    const bytes = readFileSync(join(folder, file));
    if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw new Error(`licenses/extra/${file} is not the text we downloaded (its SHA-256 changed). Get it again from the address in sources.json.`);
    texts.set(file, clean(bytes.toString('utf8')));
  }
  return {
    text: (file) => texts.get(file) ?? null,
    textsFor: (name, version = '') =>
      list.filter((extra) => extra.for.some((pattern) => matches(pattern, name, version))).map(({ file }) => ({ text: texts.get(file) ?? '', isLicense: !file.includes('NOTICE') })),
  };
}

/** Um pacote e os textos dele. `whole` é a cópia inteira, quando a do artefato veio sem a licença. */
export function noticeOf(found: Installed, whole: Installed, extras: Extras, missing: string[]): Notice {
  const files = licenseFiles(whole.dir);
  const more = extras.textsFor(found.name, found.version);
  const texts = [...files.map(({ file }) => read(file)), ...more.map(({ text }) => text)];
  if (!files.some(({ isLicense, atTop }) => isLicense && atTop) && !more.some(({ isLicense }) => isLicense)) {
    const readme = readdirSync(whole.dir).find((name) => /^readme/iu.test(name));
    const section = readme === undefined ? undefined : README_LICENSE.exec(read(join(whole.dir, readme)))?.[0];
    if (section !== undefined && REAL_TEXT.test(section)) texts.push(clean(section));
    else missing.push(`${found.name}@${found.version} (${found.license})`);
  }
  return { name: found.name, version: found.version, license: found.license, where: found.homepage, texts };
}

/** Os pacotes que o Next leva já compilados e SEM o arquivo da licença: só o nome dela no `package.json`. */
function compiledByNext(next: string, extras: Extras, missing: string[]): Notice[] {
  const compiled = join(next, 'dist', 'compiled');
  return installedIn(compiled)
    .map((found) => ({ ...found, folder: found.dir.slice(compiled.length + 1).replaceAll('\\', '/') }))
    // O que é do próprio Next (`@next/font`, `babel-packages`, que nem licença diz) está sob a licença dele.
    .filter((found) => found.license !== NOT_STATED && !matches('@next/*', found.folder) && !licenseFiles(found.dir).some(({ isLicense }) => isLicense))
    .map((found) => {
      const name = `next/dist/compiled/${found.folder}`;
      const texts = extras.textsFor(name).map(({ text }) => text);
      if (texts.length === 0) missing.push(`${name} (${found.license})`);
      return { name, version: found.version, license: found.license, where: found.homepage, texts };
    });
}
/** A pasta do pacote de onde veio um arquivo: `…/node_modules/a/node_modules/@b/c/x.js` → `node_modules/a/node_modules/@b/c`. */
export function packageFolder(source: string): string | null {
  const path = decodeURIComponent(source.replaceAll('\\', '/')).split(/turbopack:\/\/\/|\[project\]\//u).at(-1) ?? '';
  return /node_modules\/(?:.*\/node_modules\/)?(?:@[^/]+\/)?[^/]+(?=\/)/u.exec(path)?.[0] ?? null;
}

/**
 * O que o Next juntou nos arquivos dele (não sobra pasta nenhuma): os mapas do servidor dizem. Uma tela roda no servidor
 * também, então o que vai para o navegador está neles. Entram ainda as `dependencies` do projeto e o que o CSS importa.
 */
function bundledByNext(project: string): string[] {
  const folders = new Set<string>();
  const server = join(project, '.next', 'server');
  let maps = 0;
  for (const entry of readdirSync(server, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.map')) continue;
    const map = JSON.parse(readFileSync(join(entry.parentPath, entry.name), 'utf8')) as { sources?: string[]; sections?: { map: { sources?: string[] } }[] };
    for (const source of [...(map.sources ?? []), ...(map.sections ?? []).flatMap((section) => section.map.sources ?? [])]) {
      maps += 1;
      const folder = packageFolder(source);
      if (folder !== null) folders.add(folder);
    }
  }
  if (maps === 0) throw new Error(`There are no source maps in ${server}, so I cannot tell what Next put in its files.`);

  const own = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
  const css = readFileSync(join(project, 'src', 'app', 'globals.css'), 'utf8');
  const fromCss = [...css.matchAll(/^@import\s+["']((?:@[^/"']+\/)?[^./"'][^/"']*)/gmu)].map((match) => match[1] ?? '');
  const styles = fromCss.flatMap((name) => {
    const file = join(project, 'node_modules', name, 'package.json');
    return existsSync(file) ? [name, ...Object.keys((JSON.parse(readFileSync(file, 'utf8')) as { dependencies?: object }).dependencies ?? {})] : [];
  });
  for (const name of [...Object.keys(own.dependencies ?? {}), ...styles]) folders.add(`node_modules/${name}`);
  // Um mapa de fora às vezes aponta para uma pasta que não existe (`node_modules/src`): dali não saiu código nenhum.
  return [...folders].filter((folder) => existsSync(join(project, folder, 'package.json')));
}

// ─────────────────────────────── O Alpine ───────────────────────────────

export interface AlpinePackage {
  readonly name: string;
  readonly version: string;
  readonly license: string;
  /** O pacote do Alpine de onde ele saiu, e o commit da receita que o montou. */
  readonly origin: string;
  readonly commit: string;
}

export function alpinePackages(database: string): AlpinePackage[] {
  return database.split(/\n\n+/u).flatMap((block) => {
    const field = (key: string): string => new RegExp(`^${key}:(.*)$`, 'mu').exec(block)?.[1]?.trim() ?? '';
    return field('P') === '' ? [] : [{ name: field('P'), version: field('V'), license: field('L'), origin: field('o'), commit: field('c') }];
  });
}

/** As licenças de uma expressão SPDX: `BSD-3-Clause OR GPL-2.0-or-later` → as duas. */
export function licenseIds(expression: string): string[] {
  return expression.split(/[()\s]+/u).filter((word) => !['', 'AND', 'OR', 'WITH'].includes(word));
}

function alpineNotice(found: AlpinePackage, extras: Extras, missing: string[]): Notice {
  const standard = licenseIds(found.license).flatMap((id) => {
    const text = extras.text(`spdx/${id.replace(/-or-later$|\+$/u, '-only')}.txt`) ?? extras.text(`spdx/${id}-only.txt`);
    if (text === null) missing.push(`Alpine ${found.name} ${found.version}: no text for ${id} in licenses/extra/spdx`);
    return text === null ? [] : [text];
  });
  if (standard.length === 0 && licenseIds(found.license).length === 0) missing.push(`Alpine ${found.name} ${found.version}: it does not say its license`);
  const where = `aports commit ${found.commit}, folder ${found.origin}`;
  return { name: found.name, version: found.version, license: found.license, where, texts: [...extras.textsFor(`apk:${found.name}`).map(({ text }) => text), ...standard] };
}

// ─────────────────────────────── O arquivo ───────────────────────────────

const LINE = '='.repeat(100);
const heading = (title: string): string => `${LINE}\n${title}\n${LINE}`;

const OFFER = `Our written offer: for three years after we distribute a version, we will give anyone who asks the complete
source of the GPL and LGPL programs in it, for no more than the cost of sending it. Open an issue in the
Rende repository.`;

function libvipsHighlight(whole: Installed): string {
  const table = README_LICENSE.exec(read(join(whole.dir, 'README.md')).replace('## Licensing', '## License'))?.[0] ?? '';
  return `sharp-libvips ${whole.version} (LGPL-3.0-or-later)

The panel uses sharp to make small images, and sharp loads libvips. libvips and some of the libraries inside it are
under the LGPL, version 3. The LGPL-3.0 and the GPL-3.0 are both in this file. libvips is a separate file (lib/libvips-cpp.so*
in node_modules/${whole.name}): you may change it, build it again and put yours in its place.

How it is built, with the address of the source of each library: https://github.com/lovell/sharp-libvips/tree/v${whole.version}
cairo is under the Mozilla Public License 1.1. Its source: https://cairographics.org/releases/

What its authors say is inside:

${table.replace(/^## License\n+/u, '')}

The versions (versions.json): ${read(join(whole.dir, 'versions.json')).replace(/\s+/gu, ' ')}`;
}

function alpineHighlight(packages: readonly AlpinePackage[]): string {
  const gpl = packages.filter(({ license }) => license.includes('GPL'));
  const width = Math.max(...gpl.map(({ name, version }) => name.length + version.length + 1));
  return `Alpine Linux: programs under the GPL and the LGPL

This image is built on Alpine Linux. These programs are separate from Rende, and we did not change them:

${gpl.map(({ name, version, license, origin, commit }) => `  ${`${name} ${version}`.padEnd(width)}  ${license}\n  ${' '.repeat(width)}  https://github.com/alpinelinux/aports/tree/${commit} (${origin})`).join('\n')}

Each address is the recipe Alpine used, in the folder main/<name in parentheses> or community/<name in parentheses>. It has
the address of the original source and every patch. Alpine also keeps the sources at https://distfiles.alpinelinux.org/distfiles/`;
}

export function render(input: {
  readonly title: string;
  readonly version: string;
  readonly highlights: readonly string[];
  readonly groups: readonly { readonly title: string; readonly notices: readonly Notice[] }[];
  readonly own: string;
  readonly append: string | null;
}): string {
  // Um texto igual entra uma vez só, com um número: centenas de pacotes usam a mesma licença.
  const numbers = new Map<string, number>();
  const users = new Map<string, string[]>();
  const numberOf = (text: string, user: string): number => {
    const number = numbers.get(text) ?? numbers.size + 1;
    numbers.set(text, number);
    const list = users.get(text) ?? [];
    if (!list.includes(user)) users.set(text, [...list, user]);
    return number;
  };
  const lists = input.groups
    .filter(({ notices }) => notices.length > 0)
    .map(({ title, notices }) => {
      const lines = notices.map(({ name, version, license, where, texts }) => {
        const own = [...new Set(texts.map((text) => numberOf(text, `${name} ${version}`.trim())))].map((number) => `[${number}]`);
        return `${`${name} ${version}`.trim()} | ${license} | ${where === '' ? 'no address' : where} | ${own.join(' ')}`;
      });
      return `${title}: ${notices.length}\n\n${lines.join('\n')}`;
    });
  const texts = [...numbers].map(([text, number]) => `${LINE}\n[${number}] ${(users.get(text) ?? []).join(', ')}\n${LINE}\n\n${text}`);
  return `THIRD-PARTY NOTICES
Rende ${input.version}: ${input.title}

This file lists the software of other people inside ${input.title}, with its licenses.
The license of Rende itself is at the end of part 1.

Part 1  What needs your attention
Part 2  Everything inside, one line each. The numbers in [ ] are the license texts
Part 3  The license texts${input.append === null ? '' : '\nPart 4  The render agents, which come inside this image'}

${heading('PART 1: WHAT NEEDS YOUR ATTENTION')}

${[...input.highlights, OFFER].map((text, i) => `1.${i + 1}  ${text}`).join('\n\n\n')}


1.${input.highlights.length + 2}  ${input.own}

${heading('PART 2: EVERYTHING INSIDE')}

${lists.join('\n\n\n')}

${heading('PART 3: THE LICENSE TEXTS')}

${texts.join('\n\n')}
${input.append === null ? '' : `\n${heading('PART 4: THE RENDER AGENTS (/app/agent-dist)')}\n\n${input.append}\n`}`;
}

/** As licenças do próprio Rende. Se o `package.json` diz qual é, os três arquivos têm que existir. */
export function ownLicense(root: string): string {
  const { license } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { license?: string };
  const files = ['LICENSE', 'c4d/LICENSE', 'blender/LICENSE'];
  const found = files.filter((file) => existsSync(join(root, file)));
  if (license === undefined && found.length === 0) return 'Rende itself: this build does not come with a public license.';
  if (found.length < files.length) throw new Error(`Rende says it is ${license ?? 'licensed'}, but these files are missing: ${files.filter((file) => !found.includes(file)).join(', ')}`);
  return `Rende itself is ${license ?? 'licensed'}, except the scripts in c4d/ and blender/, which have their own license.\n\n${found.map((file) => `--- ${file} ---\n\n${read(join(root, file))}`).join('\n\n')}`;
}

function main(argv: string[]): void {
  const one = { type: 'string' } as const;
  const { values } = parseArgs({
    args: argv,
    options: { title: one, out: one, modules: { type: 'string', multiple: true }, package: { type: 'string', multiple: true }, texts: one, next: one, metafile: one, bun: one, node: { type: 'boolean' }, alpine: one, fonts: one, append: one },
  });
  if (values.title === undefined || values.out === undefined) throw new Error('Usage: third-party-notices.ts --title <what> --out <file> [what to look at]');
  const extras = loadExtras(join(ROOT, 'licenses', 'extra'));
  const missing: string[] = [];
  const highlights: string[] = [];

  const absent = [...(values.modules ?? []), ...(values.texts === undefined ? [] : [values.texts])].filter((folder) => !existsSync(folder));
  if (absent.length > 0) throw new Error(`These folders do not exist: ${absent.join(', ')}`);

  const wholes = new Map((values.texts === undefined ? [] : installedIn(values.texts)).map((found) => [`${found.name}@${found.version}`, found]));
  const bundled = [
    ...(values.package ?? []),
    ...(values.next === undefined ? [] : bundledByNext(values.next).map((folder) => join(values.next ?? '', folder))),
    ...(values.metafile === undefined ? [] : Object.keys((JSON.parse(readFileSync(values.metafile, 'utf8')) as { inputs: object }).inputs).flatMap((input) => packageFolder(input) ?? [])),
  ];
  const found = new Map<string, Installed>();
  for (const item of [...(values.modules ?? []).flatMap((folder) => installedIn(folder, missing)), ...[...new Set(bundled)].flatMap((folder) => describe(folder) ?? [])]) {
    if (!found.has(`${item.name}@${item.version}`)) found.set(`${item.name}@${item.version}`, item);
  }
  const packages = [...found.entries()].sort(([a], [b]) => (a < b ? -1 : 1));
  if ((values.modules !== undefined || values.metafile !== undefined) && packages.length === 0) throw new Error('No npm package was found: the folders are wrong.');
  const npm = packages.flatMap(([key, item]) => {
    const whole = wholes.get(key) ?? item;
    if (item.name.startsWith('@img/sharp-libvips-')) highlights.push(libvipsHighlight(whole));
    return [noticeOf(item, whole, extras, missing), ...(item.name === 'next' ? compiledByNext(realpathSync(whole.dir), extras, missing) : [])];
  });

  const programs: Notice[] = [];
  if (values.bun !== undefined) {
    const about = join(ROOT, 'licenses', 'extra', `bun-${values.bun}`, 'ABOUT.txt');
    if (existsSync(about)) highlights.push(read(about));
    else missing.push(`Bun ${values.bun}: there is no licenses/extra/bun-${values.bun}. The licenses of Bun change with its version`);
    programs.push({ name: 'bun', version: values.bun, license: 'MIT, with parts under other licenses', where: 'https://github.com/oven-sh/bun', texts: extras.textsFor('bun', values.bun).map(({ text }) => text) });
  }
  if (values.node === true) {
    const texts = extras.textsFor('node', process.versions.node).map(({ text }) => text);
    if (texts.length === 0) missing.push(`Node.js ${process.versions.node}`);
    programs.push({ name: 'node', version: process.versions.node, license: 'MIT, with parts under other licenses', where: 'https://github.com/nodejs/node', texts });
  }
  const alpine = values.alpine === undefined ? [] : alpinePackages(readFileSync(values.alpine, 'utf8'));
  if (values.alpine !== undefined && alpine.length === 0) throw new Error(`No Alpine package was found in ${values.alpine}.`);
  if (alpine.length > 0) highlights.push(alpineHighlight(alpine));
  const fonts = values.fonts === undefined ? [] : readdirSync(values.fonts).filter((name) => name.endsWith('-LICENSE.txt'));

  const mpl = npm.filter(({ license }) => /\bMPL-/u.test(license));
  if (mpl.length > 0) highlights.push(`Packages under the Mozilla Public License\n\nWe did not change them. Their source:\n\n${mpl.map(({ name, version, where }) => `  ${name} ${version}: ${where}`).join('\n')}`);
  if (values.append !== undefined) highlights.push('The render agents\n\nThe agents in /app/agent-dist are made with Bun, which has JavaScriptCore/WebKit and TinyCC (LGPL) inside. Read part 4.');

  const groups = [
    { title: 'npm packages', notices: npm },
    { title: 'Programs', notices: programs },
    { title: 'Alpine Linux packages', notices: alpine.map((item) => alpineNotice(item, extras, missing)) },
    { title: 'Fonts', notices: fonts.map((name) => ({ name: name.replace('-LICENSE.txt', ''), version: '', license: 'OFL-1.1', where: '', texts: [read(join(values.fonts ?? '', name))] })) },
  ];
  if (missing.length > 0) {
    console.error(`No license text for ${missing.length}:\n${missing.map((name) => `  ${name}`).join('\n')}\nPut the original text in licenses/extra (see licenses/README.md).`);
    process.exit(1);
  }
  const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string };
  const text = render({ title: values.title, version, highlights, groups, own: ownLicense(ROOT), append: values.append === undefined ? null : read(values.append) });
  writeFileSync(values.out, text);
  console.log(`${values.out}: ${groups.map(({ title, notices }) => `${notices.length} ${title}`).join(', ')}, ${Math.round(Buffer.byteLength(text) / 1024)} KB`);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
