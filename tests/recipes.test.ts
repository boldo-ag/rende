import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { flatArgs, placeholdersIn, validateRecipe } from '@/lib/recipes/validate';

const DIR = join(__dirname, '..', 'recipes');

/** Uma receita mínima do adaptador `command`, que passa sem erro, para cada teste estragar um pedaço. */
const MINIMAL = `
id: test-renderer
name: Test renderer
version: 1
adapter: command
scene: [".usd"]
detect:
  executable:
    linux: ["/opt/test/render"]
  version:
    command: ["{exe}", "--version"]
    match: 'test (\\d+)'
render:
  command: ["{exe}", "{scene}", "--frame", "{frame}", "--out", "{out_dir}/{out_base}"]
log:
  frame_started: 'Frame (\\d+)'
  progress: '(\\d+)%'
  frame_done: 'Done'
  error: ['ERROR']
outputs: "{out_dir}/{out_base}*.exr"
install:
  linux: echo ok
`;

function messages(source: string) {
  const out = validateRecipe(source);
  return { ok: out.ok, errors: out.errors.map((e) => `${e.path}: ${e.message}`), warnings: out.warnings.map((w) => `${w.path}: ${w.message}`), raw: out };
}

describe('as receitas que vêm com o Rende', () => {
  const files = readdirSync(DIR).filter((name) => name.endsWith('.yaml'));

  for (const file of files) {
    it(`${file} passa sem erro, e o id é o nome do arquivo`, () => {
      const catalog = new Map([['c4d-redshift', { version: 0, adapter: 'c4d' as const }]]);
      const out = validateRecipe(readFileSync(join(DIR, file), 'utf8'), { catalog });
      expect(out.errors).toEqual([]);
      expect(out.recipe?.id).toBe(file.replace(/\.yaml$/u, ''));
    });
  }
});

describe('validateRecipe', () => {
  it('a mínima passa sem erro nem aviso', () => {
    const out = messages(MINIMAL);
    expect([out.ok, out.errors, out.warnings]).toEqual([true, [], []]);
    expect(out.raw.recipe?.detect.executable?.linux).toEqual(['/opt/test/render']);
  });

  it('YAML quebrado diz a linha', () => {
    const out = validateRecipe('id: x\nname: [abc\nversion: 1\n');
    expect(out.ok).toBe(false);
    expect(out.errors[0]?.message).toMatch(/^This is not valid YAML/u);
    expect(out.errors[0]?.line).toBeGreaterThan(0);
  });

  it('um valor solto não é receita', () => {
    expect(messages('blender').errors).toEqual([': A recipe is a list of fields (id, name, version, adapter, render, log…), not a single value.']);
  });

  it('campo com erro de digitação, campo que falta e id ruim', () => {
    const source = MINIMAL.replace('outputs:', 'output:').replace('id: test-renderer', 'id: Test Renderer').replace("  frame_done: 'Done'\n", '');
    const out = messages(source);
    expect(out.errors).toContain(': Unknown field: output. Check the spelling.');
    expect(out.errors).toContain('id: Use lowercase letters, numbers and hyphens, 2 to 40 characters, like "blender-cycles".');
    expect(out.errors.some((e) => e.startsWith('log.frame_done:'))).toBe(true);
  });

  it('a linha do campo com problema vem junto', () => {
    const out = validateRecipe(MINIMAL.replace('"--frame", "{frame}"', '"--frame", "{fram}"'));
    const problem = out.errors.find((e) => e.path === 'render.command[3]');
    expect(problem?.message).toMatch(/^Unknown placeholder \{fram\}/u);
    expect(problem?.line).toBe(MINIMAL.split('\n').findIndex((line) => line.includes('"--frame"')) + 1);
  });

  it('o comando sem {frame} e sem {scene}', () => {
    const out = messages(MINIMAL.replace('render:\n  command: ["{exe}", "{scene}", "--frame", "{frame}", "--out", "{out_dir}/{out_base}"]', 'render:\n  command: ["{exe}", "--out", "{out_dir}"]'));
    expect(out.errors).toEqual([
      'render.command: render.command needs {frame} (one frame per task) or {start} {end} {step} (every frame of the task at once): without them, every task renders the same frame.',
      'render.command: render.command needs {scene}: the file to render.',
    ]);
  });

  it('a lacuna no lugar errado explica por quê', () => {
    const out = messages(MINIMAL.replace('"--frame", "{frame}"', '"--frame", "{frame}", "{start}", "{gpu}", "{c4dpy}"'));
    expect(out.errors).toEqual([
      'render.command[5]: {gpu} cannot be used here: it is only for render.gpu_args (repeated for each GPU): use {gpus} for the list.',
      'render.command[6]: {c4dpy} cannot be used here: it only exists with the c4d adapter.',
      'render.command: render.command uses {start} and {end} together: the first and the last frame of the task.',
    ]);
  });

  it('o padrão do log que não compila, e o que tem grupos de menos', () => {
    const out = messages(MINIMAL.replace("frame_started: 'Frame (\\d+)'", "frame_started: 'Frame \\d+'").replace("progress: '(\\d+)%'", "progress: 'Saved (PNG'"));
    expect(out.errors).toEqual([
      'log.frame_started: This pattern needs exactly one group ( ) around the frame number, like "Fra:(\\d+)" (this one has 0).',
      'log.progress: This pattern is not a valid regular expression. If you meant the literal text, put a \\ before ( ) [ ] . * + ? (like "Saved \\(PNG\\)").',
    ]);
  });

  it('o adaptador c4d monta o comando sozinho, e a licença da Maxon é só dele', () => {
    const source = MINIMAL.replace('adapter: command', 'adapter: c4d').replace('outputs:', 'license:\n  kind: maxon\noutputs:');
    expect(messages(source).errors).toContain('render.command: The c4d adapter builds the Cinema 4D command line itself: remove render.command and put extra arguments in render.extra_args.');
    expect(messages(MINIMAL.replace('outputs:', 'license:\n  kind: maxon\noutputs:')).errors).toContain('license: The Maxon license only works with the c4d adapter.');
  });

  it('o command precisa do executável e das saídas', () => {
    const source = MINIMAL.replace('  executable:\n    linux: ["/opt/test/render"]\n', '').replace('outputs: "{out_dir}/{out_base}*.exr"\n', '');
    expect(messages(source).errors).toEqual([
      ': The command adapter needs outputs: where the frames land, like "{out_dir}/{out_base}*.png".',
      'detect: The command adapter needs detect.executable: where the program is on each system (linux, win32, darwin).',
    ]);
  });

  it('caminho relativo do executável e saída fora da pasta do job', () => {
    const out = messages(MINIMAL.replace('["/opt/test/render"]', '["bin/render"]').replace('outputs: "{out_dir}/{out_base}*.exr"', 'outputs: "/tmp/{out_base}*.exr"'));
    expect(out.errors).toEqual([
      'detect.executable.linux[0]: "bin/render" is a relative path: use a full path (/opt/blender/blender, C:/Program Files/…) or just the program name, to look it up in the PATH.',
      'outputs: outputs must start with {out_dir}/: the Rende only uploads frames from the job folder.',
    ]);
  });

  it('o {take} solto avisa; no grupo, não', () => {
    const loose = messages(MINIMAL.replace('"--frame", "{frame}"', '"--frame", "{frame}", "--take", "{take}"'));
    expect(loose.warnings).toEqual(['render.command[5]: {take} is empty when the job has no take: put it in a group with its flag, like ["--take", "{take}"], and the group is left out.']);
    const grouped = messages(MINIMAL.replace('"--frame", "{frame}"', '"--frame", "{frame}", ["--take", "{take}"]'));
    expect([grouped.errors, grouped.warnings]).toEqual([[], []]);
  });

  it('os avisos do que faz falta', () => {
    const source = MINIMAL.replace(/  version:\n    command: .*\n    match: .*\n/u, '').replace("  frame_started: 'Frame (\\d+)'\n  progress: '(\\d+)%'\n", '').replace("  error: ['ERROR']\n", '').replace('install:\n  linux: echo ok\n', '');
    expect(messages(source).warnings).toEqual([
      'detect: No detect.version: machines will not say which version they have, and one job may mix two versions of the renderer.',
      'log: No log.progress: the frame shows no progress bar.',
      'log: No log.frame_started and no log.progress: the Rende only hears from the machine when a frame ends, and a long frame can look stuck.',
      'log: No log.error: a broken render is only noticed when the program exits.',
      ': No install.linux: this renderer will not show up when you turn on a cloud machine. It still runs on machines where it is installed.',
    ]);
  });

  it('o catálogo: a versão que já existe', () => {
    const out = validateRecipe(MINIMAL, { catalog: new Map([['test-renderer', { version: 3, adapter: 'command' as const }]]) });
    expect(out.errors).toEqual([]);
    expect(out.warnings.map((w) => w.message)).toEqual(['This Rende already has "test-renderer" version 3: to save a change, use version 4.']);
  });

  it('o builtin que não existe', () => {
    expect(messages(MINIMAL.replace('linux: echo ok', 'linux: builtin:houdini')).errors).toEqual(['install.linux: There is no built-in install "houdini". The built-in ones are: c4d-2026.4+redshift-2026.9.0.']);
  });

  it('arquivo grande demais', () => {
    expect(messages(`${MINIMAL}# ${'x'.repeat(70_000)}\n`).errors).toEqual([': The recipe is larger than 64 KB.']);
  });
});

describe('as lacunas', () => {
  it('acha as lacunas e ignora as chaves dobradas', () => {
    expect(placeholdersIn('{out_dir}/{out_base}####_{{literal}}')).toEqual(['out_dir', 'out_base']);
  });

  it('abre os grupos do comando', () => {
    expect(flatArgs(['{exe}', ['--take', '{take}'], '{frame}'])).toEqual(['{exe}', '--take', '{take}', '{frame}']);
  });
});
