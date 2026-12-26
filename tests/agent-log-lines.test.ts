/**
 * AS LINHAS DO LOG DO C4D (`agent/log-lines.ts`): o que derruba o render na hora, o que só avisa e o
 * resto. As linhas são as de verdade — do Commandline 2026.4.
 */
import { describe, expect, it } from 'vitest';

import { classifyLine, FATAL_MARKERS, isNoise, licenseProblem } from '../agent/log-lines';

describe('classifyLine', () => {
  it('fails early on the fatal list (document, license, writing, aborted renders)', () => {
    for (const line of [
      'Rendering failed: Asset missing',
      'Error loading document: /work/scenes/abc/shot.c4d',
      'Error rendering document',
      'Document not found',
      'Invalid License',
      'License Check error',
      'Unable to write file /work/out/job-12/shot0001.png',
      'Files cannot be written',
      'Frame rendering aborted.',
      'Rendering was internally aborted',
      'The output resolution is too high for the selected render engine',
    ]) {
      expect(classifyLine(line), line).toEqual({ kind: 'fatal' });
    }
    expect(FATAL_MARKERS.length).toBeGreaterThan(10);
  });

  it('only warns about missing textures: Redshift renders without them', () => {
    for (const line of [
      "Redshift Warning: ShaderNode rende-teste.c4d:Textura faltando.texturesampler@A2S.TextureSampler: Param tex0: Texture './tex/rende-textura-que-nao-existe.png' Not Found",
      'Asset Error: tex (Textura faltando)',
      'Asset missing: tex/1.png',
      'Redshift Warning: Could not resolve Texture C:\\Users\\Nina\\Downloads\\gobo.jpg',
    ]) {
      expect(classifyLine(line), line).toEqual({ kind: 'warning' });
    }
  });

  it('reads the frame start, the Redshift time and the end', () => {
    expect(classifyLine('Rendering frame 12 at <Tue Oct 13 05:34:56 2026>')).toEqual({ kind: 'frame', frame: 12 });
    expect(classifyLine('Redshift Info: Rendering time: 1.2s (2 device(s) used)')).toEqual({ kind: 'redshift-time', seconds: 1.2 });
    expect(classifyLine('Redshift Info: Rendering time: 7m:21s (1 device(s) used)')).toEqual({ kind: 'redshift-time', seconds: 441 });
    expect(classifyLine('Rendering successful: 8.919 sec.')).toEqual({ kind: 'success', seconds: 8.919 });
    expect(classifyLine('Progress: 66%')).toEqual({ kind: 'progress', percent: 66 });
    // O C4D às vezes passa de 100 (a farm antiga corta também).
    expect(classifyLine('Progress: 140%')).toEqual({ kind: 'progress', percent: 100 });
    expect(classifyLine('Redshift Info: License acquired')).toEqual({ kind: 'info' });
    expect(classifyLine('Loading Project: /work/scenes/abc/shot.c4d')).toEqual({ kind: 'info' });
  });

  it('keeps progress lines and blank lines out of the log tail', () => {
    expect(isNoise('Progress: 100%')).toBe(true);
    expect(isNoise('   ')).toBe(true);
    expect(isNoise('Rendering Phase: Main Render')).toBe(false);
  });
});

describe('licenseProblem (15/12/2026)', () => {
  it('finds the license line in the error or the end of the log, without the HTML of c4dpy', () => {
    expect(licenseProblem('Error: Invalid License')).toBe('Error: Invalid License');
    expect(licenseProblem('Loading\nError: License needs activation. <a href="?x">Click here to activate the license..</a>\nC4D END')).toBe('Error: License needs activation. Click here to activate the license..');
    expect(licenseProblem('License expires in 1 day.')).toBeNull();
    expect(licenseProblem('Rendering failed: Asset missing')).toBeNull();
    expect(licenseProblem(null)).toBeNull();
  });
});
