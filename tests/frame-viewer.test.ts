/**
 * O VISOR DE FRAMES (`src/lib/jobs/frame-viewer.ts`, 0.7.0): só as imagens que o navegador mostra, as
 * setas que param nas pontas, o frame aberto que fica onde está quando a lista cresce (os frames ao
 * vivo), e os vizinhos para carregar antes.
 */
import { describe, expect, it } from 'vitest';

import { hitsPicture, neighbourUrls, stepFrom, viewerCaption, viewerFrames } from '@/lib/jobs/frame-viewer';

const png = (frame: number) => ({ name: `shot${String(frame).padStart(4, '0')}.png`, frame, url: `https://r2.example/shot${frame}.png` });

describe('the frame viewer', () => {
  it('takes only the images the browser shows, in the strip order', () => {
    const images = [png(1), { name: 'shot0002.exr', frame: 2, url: null }, png(3)];
    expect(viewerFrames(images).map((frame) => frame.frame)).toEqual([1, 3]);
  });

  it('steps with the arrows and stops at the ends', () => {
    const frames = viewerFrames([png(1), png(2), png(3)]);
    expect(stepFrom(frames, 'shot0002.png', 1)).toBe('shot0003.png');
    expect(stepFrom(frames, 'shot0002.png', -1)).toBe('shot0001.png');
    expect(stepFrom(frames, 'shot0003.png', 1)).toBeNull();
    expect(stepFrom(frames, 'shot0001.png', -1)).toBeNull();
    expect(stepFrom(frames, 'gone.png', 1)).toBeNull();
  });

  it('keeps the open frame where it is when a new frame arrives: only the count moves', () => {
    const before = viewerFrames([png(1), png(2), png(3)]);
    const shown = before[2]!;
    expect(viewerCaption(before, shown)).toEqual({ title: 'Frame 3', position: '3 / 3', hasPrevious: true, hasNext: false });
    const after = viewerFrames([png(1), png(2), png(3), png(4)]);
    expect(viewerCaption(after, shown)).toEqual({ title: 'Frame 3', position: '3 / 4', hasPrevious: true, hasNext: true });
    expect(stepFrom(after, shown.name, 1)).toBe('shot0004.png');
    // Saiu da faixa (que mostra os que chegaram por último): continua na tela, sem posição.
    expect(viewerCaption(viewerFrames([png(4)]), shown)).toEqual({ title: 'Frame 3', position: '— / 1', hasPrevious: false, hasNext: false });
  });

  it('preloads the neighbours of the open frame', () => {
    const frames = viewerFrames([png(1), png(2), png(3)]);
    expect(neighbourUrls(frames, 'shot0002.png')).toEqual(['https://r2.example/shot1.png', 'https://r2.example/shot3.png']);
    expect(neighbourUrls(frames, 'shot0001.png')).toEqual(['https://r2.example/shot2.png']);
    expect(neighbourUrls(frames, null)).toEqual([]);
  });
});

describe('a click on the stage', () => {
  it('hits the picture only inside the part of the box it fills (object-fit: contain)', () => {
    // Uma caixa 1000 x 400 com um frame 16:9: a imagem fica com 711 x 400, no meio.
    const box = { width: 1000, height: 400 };
    const frame = { width: 1920, height: 1080 };
    expect(hitsPicture(box, frame, 500, 200)).toBe(true);
    expect(hitsPicture(box, frame, 100, 200)).toBe(false);
    expect(hitsPicture(box, frame, 900, 200)).toBe(false);
    // Uma caixa alta: faixas em cima e embaixo.
    expect(hitsPicture({ width: 400, height: 1000 }, frame, 200, 50)).toBe(false);
    expect(hitsPicture({ width: 400, height: 1000 }, frame, 200, 500)).toBe(true);
    // Ainda carregando (sem o tamanho): conta como imagem, e não fecha.
    expect(hitsPicture(box, { width: 0, height: 0 }, 10, 10)).toBe(true);
  });
});
