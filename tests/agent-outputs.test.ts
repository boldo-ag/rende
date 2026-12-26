/**
 * AS SAÍDAS (`agent/outputs.ts`): os frames achados pelos arquivos, a limpeza antes do render, o
 * AOV com arquivo próprio recolhido para `AOV/` e a lista de arquivos do `complete`. Os nomes são os
 * que o Commandline do C4D 2026.4 gravou neste Mac (13/10/2026).
 */
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  collectAovs,
  fileFrame,
  formatFrameRanges,
  frameFiles,
  reportName,
  framesWithImage,
  isImageFile,
  mainImageFrame,
  outputBase,
  removeStaleOutputs,
  rootFileNames,
  snapshotImages,
  taskFiles,
  taskFrameList,
  trailingFrame,
  walkFiles,
} from '../agent/outputs';

describe('names and frames', () => {
  it('turns the scene name into a safe base for the output files', () => {
    expect(outputBase('rende-teste.c4d')).toBe('rende-teste');
    expect(outputBase('OPERA TEASER V2 CENA04_R3.c4d')).toBe('OPERA_TEASER_V2_CENA04_R3');
    expect(outputBase('cenas/Ação final!.C4D')).toBe('Acao_final');
    expect(outputBase('###.c4d')).toBe('frame');
    // Os takes mandados juntos (22/10/2026): o take no fim, limpo do mesmo jeito.
    expect(outputBase('OPERA TEASER CENA04.c4d', 'Wide')).toBe('OPERA_TEASER_CENA04_Wide');
    expect(outputBase('cena.c4d', 'Close Up / Ação')).toBe('cena_Close_Up_Acao');
    expect(outputBase('cena.c4d', '***')).toBe('cena');
    expect(outputBase('cena.c4d', null)).toBe('cena');
  });

  it('lists the frames of a task, with the step', () => {
    expect(taskFrameList({ start: 1, end: 4, step: 1 })).toEqual([1, 2, 3, 4]);
    expect(taskFrameList({ start: 120, end: 130, step: 5 })).toEqual([120, 125, 130]);
  });

  it('reads the frame of a main image in the C4D name formats', () => {
    expect(mainImageFrame('rende-teste0001.png', 'rende-teste')).toBe(1);
    expect(mainImageFrame('shot.0120.exr', 'shot')).toBe(120);
    expect(mainImageFrame('shot_0120.tif', 'shot')).toBe(120);
    expect(mainImageFrame('shot120.png', 'shot')).toBe(120);
    expect(mainImageFrame('shot0001', 'shot')).toBe(1);
    expect(mainImageFrame('shot12345.png', 'shot')).toBe(12345);
    // Base que termina em número: os dígitos do frame vêm DEPOIS da base.
    expect(mainImageFrame('SHOT_0100001.png', 'SHOT_010')).toBe(1);
    // Não é a imagem principal.
    expect(mainImageFrame('rende-teste_AOV_Cryptomatte0001.exr', 'rende-teste')).toBeNull();
    expect(mainImageFrame('shot0001.png.tmp', 'shot')).toBeNull();
    expect(mainImageFrame('shot0001.txt', 'shot')).toBeNull();
    expect(mainImageFrame('other0001.png', 'shot')).toBeNull();
  });

  it('reads the frame at the end of an AOV name', () => {
    expect(trailingFrame('rende-teste_AOV_diffuse filter_1_0001.exr')).toBe(1);
    expect(trailingFrame('rende-teste_AOV_Cryptomatte0012.exr')).toBe(12);
    expect(trailingFrame('preview.jpg')).toBeNull();
    expect(fileFrame('SHOT_0100001.png', 'SHOT_010')).toBe(1);
    expect(fileFrame('AOV/SHOT_010_AOV_Cryptomatte0001.exr', 'SHOT_010')).toBe(1);
    expect(isImageFile('a.EXR')).toBe(true);
    expect(isImageFile('scene.c4d')).toBe(false);
  });

  it('counts the frames of the task that have their main image', () => {
    const names = ['rende-teste0001.png', 'rende-teste0002.png', 'rende-teste0009.png', 'rende-teste_AOV_Cryptomatte0003.exr', 'notes.txt'];
    expect([...framesWithImage(names, 'rende-teste', new Set([1, 2, 3, 4]))].sort()).toEqual([1, 2]);
  });

  it('writes missing frames as ranges', () => {
    expect(formatFrameRanges([3, 4, 1, 9, 10, 11])).toBe('1, 3-4, 9-11');
    expect(formatFrameRanges([7])).toBe('7');
  });
});

describe('on disk', () => {
  let root: string;
  let jobDir: string;
  let sceneDir: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'rende-outputs-'));
    jobDir = join(root, 'out', 'job-12');
    sceneDir = join(root, 'scenes', 'abc');
    await mkdir(join(jobDir, 'AOV'), { recursive: true });
    await mkdir(join(sceneDir, 'tex'), { recursive: true });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const write = (path: string, bytes = 10): Promise<void> => writeFile(path, Buffer.alloc(bytes));

  it('removes what an earlier attempt of THESE frames left, and nothing else', async () => {
    await write(join(jobDir, 'shot0001.png'));
    await write(join(jobDir, 'shot0005.png'));
    await write(join(jobDir, 'AOV', 'shot_AOV_diffuse filter_1_0002.exr'));
    await write(join(jobDir, 'AOV', 'shot_AOV_diffuse filter_1_0006.exr'));
    await write(join(jobDir, 'shot_AOV_Cryptomatte0003.exr'));
    expect(await removeStaleOutputs(jobDir, 'shot', new Set([1, 2, 3, 4]))).toBe(3);
    expect((await walkFiles(jobDir)).map((file) => file.name).sort()).toEqual(['AOV/shot_AOV_diffuse filter_1_0006.exr', 'shot0005.png']);
  });

  it('moves the AOV with its own path into AOV/ (from the job root and from the scene folder), and lists the task files', async () => {
    const texture = join(sceneDir, 'tex', 'wood.png');
    await write(texture);
    const old = new Date(Date.now() - 3600_000);
    await utimes(texture, old, old);
    const snapshot = await snapshotImages(sceneDir);
    const started = Date.now() - 1000;

    // O que o Commandline gravou (os nomes de verdade do teste neste Mac).
    for (const frame of ['0001', '0002']) {
      await write(join(jobDir, `rende-teste${frame}.png`), 100);
      await write(join(jobDir, 'AOV', `rende-teste_AOV_diffuse filter_1_${frame}.exr`), 200);
      await write(join(jobDir, `rende-teste_AOV_Cryptomatte${frame}.exr`), 300);
    }
    // E o que, na torre, caiu na pasta da cena.
    await write(join(sceneDir, 'rende-teste_AOV_Object0001.exr'), 50);
    // A imagem principal de OUTRA tarefa (frame 9) fica onde está.
    await write(join(jobDir, 'rende-teste0009.png'));

    const moved = await collectAovs({ jobDir, base: 'rende-teste', frames: new Set([1, 2]), sceneDir, sceneSnapshot: snapshot });
    expect(moved.sort()).toEqual(['AOV/rende-teste_AOV_Cryptomatte0001.exr', 'AOV/rende-teste_AOV_Cryptomatte0002.exr', 'AOV/rende-teste_AOV_Object0001.exr']);
    expect((await rootFileNames(jobDir)).sort()).toEqual(['rende-teste0001.png', 'rende-teste0002.png', 'rende-teste0009.png']);
    expect(await readdir(join(sceneDir, 'tex'))).toEqual(['wood.png']);

    expect(await taskFiles(jobDir, 'rende-teste', new Set([1, 2]), started)).toEqual([
      { name: 'AOV/rende-teste_AOV_Cryptomatte0001.exr', bytes: 300, frame: 1, key: null },
      { name: 'AOV/rende-teste_AOV_Cryptomatte0002.exr', bytes: 300, frame: 2, key: null },
      { name: 'AOV/rende-teste_AOV_diffuse filter_1_0001.exr', bytes: 200, frame: 1, key: null },
      { name: 'AOV/rende-teste_AOV_diffuse filter_1_0002.exr', bytes: 200, frame: 2, key: null },
      { name: 'AOV/rende-teste_AOV_Object0001.exr', bytes: 50, frame: 1, key: null },
      { name: 'rende-teste0001.png', bytes: 100, frame: 1, key: null },
      { name: 'rende-teste0002.png', bytes: 100, frame: 2, key: null },
    ]);
  });

  it('lists ONE frame while the render goes, with the names the files will have at the end (frames ao vivo, 0.7.0)', async () => {
    // Uma textura com número no nome, que já estava na pasta da cena: não é saída.
    await write(join(sceneDir, 'tex', 'seq0001.png'));
    const snapshot = await snapshotImages(sceneDir);
    await write(join(jobDir, 'rende-teste0001.png'), 100);
    await write(join(jobDir, 'AOV', 'rende-teste_AOV_diffuse filter_1_0001.exr'), 200);
    await write(join(jobDir, 'rende-teste_AOV_Cryptomatte0001.exr'), 300);
    await write(join(sceneDir, 'rende-teste_AOV_Object0001.exr'), 50);
    // Os do frame seguinte, ainda sendo escritos, e os de outra tarefa: de fora.
    await write(join(jobDir, 'rende-teste0002.png'), 100);
    await write(join(jobDir, 'rende-teste_AOV_Cryptomatte0002.exr'), 10);
    await write(join(jobDir, 'rende-teste0009.png'));

    const files = await frameFiles({ jobDir, base: 'rende-teste', sceneDir, sceneSnapshot: snapshot }, 1);
    expect(files.map((file) => [file.name, file.source.slice(root.length), file.bytes])).toEqual([
      ['AOV/rende-teste_AOV_Cryptomatte0001.exr', '/out/job-12/rende-teste_AOV_Cryptomatte0001.exr', 300],
      ['AOV/rende-teste_AOV_diffuse filter_1_0001.exr', '/out/job-12/AOV/rende-teste_AOV_diffuse filter_1_0001.exr', 200],
      ['AOV/rende-teste_AOV_Object0001.exr', '/scenes/abc/rende-teste_AOV_Object0001.exr', 50],
      ['rende-teste0001.png', '/out/job-12/rende-teste0001.png', 100],
    ]);
    expect(files.every((file) => file.mtimeMs > 0)).toBe(true);
    // Os nomes são os mesmos que a lista do `complete` vai ter depois de recolher os AOVs.
    await collectAovs({ jobDir, base: 'rende-teste', frames: new Set([1]), sceneDir, sceneSnapshot: snapshot });
    const finalNames = (await taskFiles(jobDir, 'rende-teste', new Set([1]), Date.now() - 60_000)).filter((file) => file.frame === 1).map((file) => file.name);
    expect(finalNames).toEqual(files.map((file) => file.name));
  });

  it('a scene saved with the artist computer path (the job #145): the AOV goes into AOV/ with its own name, and no refused name reaches the server', async () => {
    const snapshot = await snapshotImages(sceneDir);
    // O que o C4D do Linux escreveu com `./C:/Users/Nina/…/AOV/$prj_AOV` na cena.
    const stray = join(jobDir, 'C:', 'Users', 'Nina', 'OneDrive', 'CENA 6_V2', 'AOV');
    await mkdir(stray, { recursive: true });
    await write(join(jobDir, 'shot_0091.png'), 100);
    await write(join(jobDir, 'AOV', 'shot_AOV_beauty_1_0091.exr'), 200);
    await write(join(stray, 'shot_Cryptomatte0091.exr'), 300);
    // E o mesmo caminho como NOME de arquivo, com `\` (o C4D do Windows com um caminho de outro disco).
    await write(join(jobDir, 'D:\\Renders\\shot_Mask0091.exr'), 40);

    // Ao vivo: os nomes já são os do fim.
    const live = await frameFiles({ jobDir, base: 'shot', sceneDir, sceneSnapshot: snapshot }, 91);
    expect(live.map((file) => file.name).sort()).toEqual(['AOV/shot_AOV_beauty_1_0091.exr', 'AOV/shot_Cryptomatte0091.exr', 'AOV/shot_Mask0091.exr', 'shot_0091.png']);

    const moved = await collectAovs({ jobDir, base: 'shot', frames: new Set([91]), sceneDir, sceneSnapshot: snapshot });
    expect(moved.sort()).toEqual(['AOV/shot_Cryptomatte0091.exr', 'AOV/shot_Mask0091.exr']);
    const names = (await taskFiles(jobDir, 'shot', new Set([91]), Date.now() - 60_000)).map((file) => file.name);
    expect(names).toEqual(['AOV/shot_AOV_beauty_1_0091.exr', 'AOV/shot_Cryptomatte0091.exr', 'AOV/shot_Mask0091.exr', 'shot_0091.png']);
  });

  it('the report name: the root and clean AOV/ names stay; anything else becomes AOV/<file>', () => {
    expect(reportName('shot0001.png')).toBe('shot0001.png');
    expect(reportName('AOV/shot_AOV_beauty_1_0001.exr')).toBe('AOV/shot_AOV_beauty_1_0001.exr');
    expect(reportName('C:/Users/Nina/AOV/shot_Cryptomatte0001.exr')).toBe('AOV/shot_Cryptomatte0001.exr');
    expect(reportName('AOV/../shot0001.exr')).toBe('AOV/shot0001.exr');
    expect(reportName('AOV/C:\\Renders\\x0001.exr')).toBe('AOV/x0001.exr');
    expect(reportName('renders/x0001.exr')).toBe('AOV/x0001.exr');
  });
});
