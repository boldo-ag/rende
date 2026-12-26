/**
 * O ENVIO NO NAVEGADOR (marco 4): o preview do `.c4d` (byte 45), o índice do zip (com ZIP64), o
 * `.c4d` que a regra da farm antiga escolhe, e o `readSceneFile` inteiro — com a cena de teste de
 * verdade (`tests/fixtures/rende-teste.c4d`, que tem preview) e zips montados aqui.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { readSceneFile, SceneFileError } from '@/lib/client/scene-file';
import { c4dPreviewEnd, c4dPreviewLength, C4D_PREVIEW_OFFSET, extractC4dPreview } from '@/lib/scenes/c4d-preview';
import { extensionsText, isScenePath, jobNameFromScene, pickSceneFile, sceneCandidates, sceneUploadKind } from '@/lib/scenes/names';
import { readCentralDirectory, readEndOfZip, ZipReadError } from '@/lib/scenes/zip';

import { makeZip } from './support/zip-writer';

const FIXTURES = join(__dirname, 'fixtures');
const SCENE = new Uint8Array(readFileSync(join(FIXTURES, 'rende-teste.c4d')));
const BLOCKING_SCENE = new Uint8Array(readFileSync(join(FIXTURES, 'rende-teste-bloqueio.c4d')));

function file(bytes: Uint8Array, name: string): File {
  return new File([bytes as Uint8Array<ArrayBuffer>], name);
}

const isJpeg = (bytes: Uint8Array | null): boolean => bytes !== null && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9;

describe('the .c4d preview', () => {
  it('reads the JPEG at byte 45, with the length from bytes 41-44', () => {
    const length = c4dPreviewLength(SCENE.subarray(0, 45));
    expect(length).toBeGreaterThan(1000);
    expect(c4dPreviewEnd(SCENE.subarray(0, 45))).toBe(C4D_PREVIEW_OFFSET + (length ?? 0));
    const jpeg = extractC4dPreview(SCENE);
    expect(isJpeg(jpeg)).toBe(true);
    expect(jpeg?.length).toBe(length);
    expect(isJpeg(extractC4dPreview(BLOCKING_SCENE))).toBe(true);
  });

  it('gives up on a file that is not a .c4d with a preview, and never searches further in', () => {
    expect(c4dPreviewLength(new Uint8Array(10))).toBeNull();
    const noMarker = SCENE.slice(0, 200);
    noMarker[40] = 0x02;
    expect(c4dPreviewLength(noMarker)).toBeNull();
    const notC4d = SCENE.slice();
    notC4d[0] = 0x50;
    expect(extractC4dPreview(notC4d)).toBeNull();
    // O começo só (o JPEG cortado) não vira thumb.
    expect(extractC4dPreview(SCENE.subarray(0, 100))).toBeNull();
    const broken = SCENE.slice();
    broken[45] = 0x00;
    expect(extractC4dPreview(broken)).toBeNull();
  });
});

describe('the scene file names', () => {
  it('takes a .zip or a .c4d, and a safe path inside the zip', () => {
    expect(sceneUploadKind('CENA04.ZIP')).toBe('zip');
    expect(sceneUploadKind('cena.c4d')).toBe('scene');
    expect(sceneUploadKind('cena.rar')).toBeNull();
    // O `.blend` só quando a farm tem uma receita que o renderiza (etapa 5).
    expect(sceneUploadKind('shot.blend')).toBeNull();
    expect(sceneUploadKind('shot.blend', ['.c4d', '.blend'])).toBe('scene');
    expect(sceneUploadKind('shot.blend1', ['.c4d', '.blend'])).toBeNull();
    expect(isScenePath('shots/shot_010.blend', ['.c4d', '.blend'])).toBe(true);
    expect(jobNameFromScene('shots/shot_010.blend')).toBe('shot_010');
    expect(extensionsText(['.c4d', '.blend', '.usd'])).toBe('.c4d, .blend or .usd');
    expect(isScenePath('CENA04/CENA04_R3.c4d')).toBe(true);
    for (const bad of ['../x.c4d', '/abs/x.c4d', 'C:/x.c4d', 'dir/x.png', '']) expect(isScenePath(bad)).toBe(false);
    expect(jobNameFromScene('CENA04/CENA04_R3.c4d')).toBe('CENA04_R3');
  });

  it("picks the .c4d like the old farm: the only one, the zip's name, a partial match, the first", () => {
    const candidates = sceneCandidates(['__MACOSX/CENA04/._CENA04.c4d', 'CENA04/xref/prop.c4d', 'CENA04/CENA04.c4d', 'CENA04/.hidden.c4d', 'CENA04/tex/wood.jpg']);
    expect(candidates).toEqual(['CENA04/CENA04.c4d', 'CENA04/xref/prop.c4d']);
    expect(pickSceneFile(candidates, 'CENA04.zip')).toBe('CENA04/CENA04.c4d');
    expect(pickSceneFile(['a/Shot 10.c4d', 'a/other.c4d'], 'shot_10.zip')).toBe('a/Shot 10.c4d');
    expect(pickSceneFile(['a/OPERA_CENA04_R3.c4d', 'a/xref.c4d'], 'CENA04.zip')).toBe('a/OPERA_CENA04_R3.c4d');
    expect(pickSceneFile(['a/gamma.c4d', 'a/beta.c4d'], 'unrelated.zip')).toBe('a/gamma.c4d');
    expect(pickSceneFile(['only/one.c4d'], 'x.zip')).toBe('only/one.c4d');
    expect(pickSceneFile([], 'x.zip')).toBeNull();
    // A cena do Blender num zip, com o backup `.blend1` ao lado (etapa 5).
    expect(sceneCandidates(['shot/shot.blend', 'shot/shot.blend1', 'shot/tex/a.png'], ['.c4d', '.blend'])).toEqual(['shot/shot.blend']);
    expect(pickSceneFile(['shot/Shot 10.blend', 'shot/lib.blend'], 'shot_10.zip')).toBe('shot/Shot 10.blend');
  });
});

describe('the zip index', () => {
  const entries = [
    { name: 'rende-teste/rende-teste.c4d', data: SCENE, method: 8 as const },
    { name: 'rende-teste/tex/note.txt', data: new TextEncoder().encode('hello'), method: 0 as const },
  ];

  it('reads the central directory, with or without ZIP64', () => {
    for (const zip64 of [false, true]) {
      const zip = makeZip(entries, { zip64, comment: 'a comment' });
      const end = readEndOfZip(zip, 0);
      const directory = 'directory' in end ? end.directory : null;
      if (zip64) expect('zip64RecordAt' in end).toBe(true);
      else expect(directory?.count).toBe(2);
    }
    const plain = makeZip(entries);
    const end = readEndOfZip(plain, 0);
    if (!('directory' in end)) throw new Error('expected a plain zip');
    const list = readCentralDirectory(plain.subarray(end.directory.offset, end.directory.offset + end.directory.size), end.directory.count);
    expect(list.map((entry) => [entry.name, entry.method, entry.size])).toEqual([
      ['rende-teste/rende-teste.c4d', 8, SCENE.length],
      ['rende-teste/tex/note.txt', 0, 5],
    ]);
  });

  it('refuses what is not a zip', () => {
    expect(() => readEndOfZip(new Uint8Array(100), 0)).toThrow(ZipReadError);
    expect(() => readEndOfZip(new Uint8Array(5), 0)).toThrow('This is not a zip file.');
  });
});

describe('readSceneFile (the browser side, on Node)', () => {
  it('a loose .c4d: one scene and its preview', async () => {
    const read = await readSceneFile(file(SCENE, 'rende-teste.c4d'));
    expect(read).toMatchObject({ kind: 'scene', scenes: ['rende-teste.c4d'], defaultScene: 'rende-teste.c4d' });
    expect(isJpeg(await read.preview('rende-teste.c4d'))).toBe(true);
  });

  it('a zip: lists the .c4d, picks one, and inflates only the start of it for the preview (Deflate, stored, ZIP64)', async () => {
    for (const [method, zip64] of [
      [8, false],
      [0, false],
      [8, true],
    ] as const) {
      const zip = makeZip(
        [
          { name: 'rende-teste/rende-teste.c4d', data: SCENE, method },
          { name: 'rende-teste/xref.c4d', data: BLOCKING_SCENE, method },
          { name: '__MACOSX/rende-teste/._rende-teste.c4d', data: new Uint8Array(10), method: 0 },
        ],
        { zip64 },
      );
      const read = await readSceneFile(file(zip, 'rende-teste.zip'));
      expect(read.kind).toBe('zip');
      expect(read.scenes).toEqual(['rende-teste/rende-teste.c4d', 'rende-teste/xref.c4d']);
      expect(read.defaultScene).toBe('rende-teste/rende-teste.c4d');
      const preview = await read.preview(read.defaultScene);
      expect(preview).toEqual(extractC4dPreview(SCENE));
      expect(await read.preview('rende-teste/xref.c4d')).toEqual(extractC4dPreview(BLOCKING_SCENE));
      expect(await read.preview('not/there.c4d')).toBeNull();
    }
  });

  it('a scene without a preview still goes (no thumb); a zip without .c4d or a broken zip does not', async () => {
    const plain = SCENE.slice();
    plain[40] = 0x02;
    const read = await readSceneFile(file(makeZip([{ name: 'a.c4d', data: plain }]), 'a.zip'));
    expect(await read.preview('a.c4d')).toBeNull();
    await expect(readSceneFile(file(makeZip([{ name: 'a/readme.txt', data: new Uint8Array(3) }]), 'a.zip'))).rejects.toThrow('There is no .c4d file in this zip.');
    await expect(readSceneFile(file(new Uint8Array(300), 'broken.zip'))).rejects.toThrow(SceneFileError);
    await expect(readSceneFile(file(new Uint8Array(3), 'scene.blend'))).rejects.toThrow('Send a .zip');
  });
});
