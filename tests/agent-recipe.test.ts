/**
 * A RECEITA NO AGENTE (etapa 2, `agent/recipe.ts`): o Redshift lido de `recipes/c4d-redshift.yaml` tem que ser
 * EXATAMENTE o de antes. As listas abaixo são as que estavam escritas no código até o agente 0.19.5.
 */
import { describe, expect, it } from 'vitest';

import { commandlineArgs } from '../agent/c4d';
import { FATAL_MARKERS, LICENSE_MARKERS, WARNING_MARKERS, classifyLine } from '../agent/log-lines';
import { buildCommand, buildEnv, fill, loadRecipe, logRulesOf, percentOf, recipeOfTask, REDSHIFT_RECIPE, rulesFor } from '../agent/recipe';
import { claimWants } from '../agent/task';
import { readFileSync } from 'node:fs';
import { redshiftVersionOf, versionFromEnv } from '../agent/redshift-version';

const OLD_FATAL = [
  'Document not found',
  'Project not found',
  'Error rendering project',
  'Error loading project',
  'Error rendering document',
  'Error loading document',
  'Rendering failed',
  'Invalid License',
  'License Check error',
  'License needs activation',
  'Files cannot be written',
  'Unable to write file',
  'Enter Registration Data',
  'The output resolution is too high for the selected render engine',
  '[rlm] abort_on_license_fail enabled',
  'Frame rendering aborted',
  'Rendering was internally aborted',
  'ImportError: No module named site',
];
const OLD_WARNING = ['Asset missing', 'Asset Error', 'Could not resolve Texture', 'Redshift Warning:'];

describe('o Redshift pela receita é o mesmo de antes', () => {
  it('as mesmas linhas derrubam o render e as mesmas só avisam', () => {
    expect([...FATAL_MARKERS].sort()).toEqual([...OLD_FATAL].sort());
    expect([...WARNING_MARKERS].sort()).toEqual([...OLD_WARNING].sort());
    expect(LICENSE_MARKERS).toEqual(['Invalid License', 'License Check error', 'License needs activation', 'Enter Registration Data', '[rlm] abort_on_license_fail enabled']);
  });

  it('"abort_on_license_fail disabled" não derruba o render', () => {
    expect(classifyLine('[rlm] abort_on_license_fail disabled')).toEqual({ kind: 'info' });
    expect(classifyLine('[rlm] abort_on_license_fail enabled')).toEqual({ kind: 'fatal' });
  });

  it('o começo, o fim e o percentual do frame', () => {
    expect(classifyLine('Rendering frame 12 at 2026-12-20 10:00')).toEqual({ kind: 'frame', frame: 12 });
    expect(classifyLine('Rendering frame -3 at x')).toEqual({ kind: 'frame', frame: -3 });
    expect(classifyLine('Rendering successful: 47.3 sec.')).toEqual({ kind: 'success', seconds: 47.3 });
    expect(classifyLine('Progress: 140%')).toEqual({ kind: 'progress', percent: 100 });
    expect(classifyLine('Redshift Info: Rendering time: 1m:2.5s (1 GPU)')).toEqual({ kind: 'redshift-time', seconds: 62.5 });
  });

  it('a versão do Redshift: a variável da VM e a linha do console', () => {
    expect(versionFromEnv({ RENDE_REDSHIFT_VERSION: '2026.9.0' })).toBe('2026.9.0');
    expect(redshiftVersionOf('21:27:46   1586MB INFO:         Redshift Version: 2026.7.0, Jun  2 2026')).toBe('2026.7.0');
  });

  it('os argumentos do Commandline: -redshift-gpu por placa e o -redshift-log-console no fim', () => {
    const target = { scene: '/w/shot.c4d', start: 1, end: 3, step: 1, take: null, outDir: '/w/out/job-1', base: 'shot', gpus: [0, 1] };
    expect(commandlineArgs('linux', target)).toEqual([
      '-nogui', '-noopengl', '-render', '/w/shot.c4d', '-frame', '1', '3', '1',
      '-redshift-gpu', '0', '-redshift-gpu', '1',
      '-oimage', '/w/out/job-1/shot', '-omultipass', '/w/out/job-1/AOV/shot_AOV',
      '-redshift-log-console', 'Info',
    ]);
    expect(commandlineArgs('linux', { ...target, redshiftLog: 'Debug' }).slice(-2)).toEqual(['-redshift-log-console', 'Debug']);
  });
});

describe('as peças da receita', () => {
  it('a receita embutida é a do arquivo', () => {
    expect([REDSHIFT_RECIPE.id, REDSHIFT_RECIPE.adapter, REDSHIFT_RECIPE.license?.kind]).toEqual(['c4d-redshift', 'c4d', 'maxon']);
  });

  it('uma receita quebrada não liga, e diz o que está errado', () => {
    expect(() => loadRecipe('id: xy\n', 'teste')).toThrow(/The recipe teste is not valid:\n {2}name: This field is required\./u);
  });

  it('o percentual de dois grupos é a conta', () => {
    const rules = logRulesOf({ ...REDSHIFT_RECIPE, log: { ...REDSHIFT_RECIPE.log, progress: 'Sample (\\d+)/(\\d+)' } });
    expect(percentOf(rules.progress!.exec('Fra:1 | Sample 64/256')!)).toBe(25);
    expect(classifyLine('Sample 64/256', rules)).toEqual({ kind: 'progress', percent: 25 });
  });

  it('o fim do frame sem grupo não tem segundos', () => {
    const rules = logRulesOf({ ...REDSHIFT_RECIPE, log: { ...REDSHIFT_RECIPE.log, frame_done: '^Saved: ' } });
    expect(classifyLine('Saved: /w/out/shot0001.png', rules)).toEqual({ kind: 'success' });
  });

  it('as lacunas', () => {
    expect(fill('-gpu={gpu} {{x}} {nada}', { gpu: '2' })).toBe('-gpu=2 {x} {nada}');
  });

  it('as lacunas com número no nome ({c4dpy}, {c4d_dir})', () => {
    expect(fill('{c4dpy} {c4d_dir}', { c4dpy: '/c4d/c4dpy', c4d_dir: '/c4d' })).toBe('/c4d/c4dpy /c4d');
  });
});

describe('o comando pela receita (etapa 3a)', () => {
  it('o grupo some inteiro com uma lacuna vazia; o argumento solto fica', () => {
    expect(buildCommand(['a', ['--take', '{take}'], '{out_dir}'], { take: '', out_dir: '/o' })).toEqual(['a', '/o']);
    expect(buildCommand(['a', ['--take', '{take}']], { take: 'Main' })).toEqual(['a', '--take', 'Main']);
  });

  it('a variável de ambiente com lacuna vazia fica de fora', () => {
    const env = { CUDA_DEVICE_ORDER: 'PCI_BUS_ID', CUDA_VISIBLE_DEVICES: '{gpus}' };
    expect(buildEnv(env, { gpus: '0,1' })).toEqual({ CUDA_DEVICE_ORDER: 'PCI_BUS_ID', CUDA_VISIBLE_DEVICES: '0,1' });
    expect(buildEnv(env, { gpus: '' })).toEqual({ CUDA_DEVICE_ORDER: 'PCI_BUS_ID' });
  });
});

describe('a receita que vem na tarefa (etapa 3b)', () => {
  const redshiftYaml = readFileSync('recipes/c4d-redshift.yaml', 'utf8');
  const warnings: string[] = [];
  const warn = (line: string) => warnings.push(line);

  it('sem texto, a embutida (o servidor de antes, ou o texto ainda não está no banco)', () => {
    expect(recipeOfTask({ recipe: null }, warn)).toBe(REDSHIFT_RECIPE);
    expect(recipeOfTask({ recipe: { id: 'c4d-redshift', version: 1, yaml: null } }, warn)).toBe(REDSHIFT_RECIPE);
  });

  it('com texto, a do servidor, conferida uma vez por versão', () => {
    const yaml = redshiftYaml.replace(/^version: 1$/mu, 'version: 7').replace("frame_done: '^Rendering successful: ([\\d.]+) sec'", "frame_done: '^All done in ([\\d.]+) sec'");
    const recipe = recipeOfTask({ recipe: { id: 'c4d-redshift', version: 7, yaml } }, warn);
    expect(recipe.version).toBe(7);
    expect(classifyLine('All done in 12 sec', rulesFor(recipe))).toEqual({ kind: 'success', seconds: 12 });
    expect(recipeOfTask({ recipe: { id: 'c4d-redshift', version: 7, yaml: 'nada' } }, warn)).toBe(recipe);
  });

  it('o texto que não confere, ou de outro id, cai na embutida com um aviso; sem embutida, erro', () => {
    warnings.length = 0;
    expect(recipeOfTask({ recipe: { id: 'c4d-redshift', version: 9, yaml: 'id: c4d-redshift\n' } }, warn)).toBe(REDSHIFT_RECIPE);
    expect(recipeOfTask({ recipe: { id: 'c4d-redshift', version: 10, yaml: redshiftYaml.replace('id: c4d-redshift', 'id: other') } }, warn)).toBe(REDSHIFT_RECIPE);
    expect(warnings).toHaveLength(2);
    expect(() => recipeOfTask({ recipe: { id: 'blender-cycles', version: 1, yaml: null } }, warn)).toThrow(/blender-cycles/u);
  });

  it('o claim pede as receitas só a um servidor que as conhece', () => {
    expect(claimWants({ recipes: true })).toEqual({ recipes: ['c4d-redshift'] });
    expect(claimWants({ recipes: false })).toBeUndefined();
  });
});
