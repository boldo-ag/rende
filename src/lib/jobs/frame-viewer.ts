/**
 * O VISOR DE FRAMES do job (0.7.0) — as regras, puras, do modal que abre um frame da faixa por cima
 * da página (`src/components/jobs/frame-viewer.tsx`). A imagem abre num modal, e não em
 * outra aba, e as setas ← e → do teclado passam de um frame para o outro.
 *
 *   - No visor entram só as imagens que o navegador mostra (PNG e JPEG, com link): EXR não tem preview.
 *   - O frame aberto é guardado pelo NOME, e não pela posição: com os frames ao vivo, a lista cresce a
 *     cada atualização da página (5 s), e o frame aberto fica onde está — nada fecha nem pula; o
 *     "3 / 12" só passa a "3 / 13".
 *   - ← e → param nas pontas (não dão a volta): no último frame, a seta espera o próximo chegar.
 *   - Os vizinhos são carregados antes, para a seta trocar na hora.
 */

import type { FrameImage } from './read';

/** Um frame que o visor mostra (com o link de leitura do R2). */
export interface ViewerFrame {
  readonly name: string;
  readonly frame: number | null;
  readonly url: string;
}

/** As imagens da faixa que o navegador mostra, na ordem da faixa (a dos frames). */
export function viewerFrames(images: readonly FrameImage[]): ViewerFrame[] {
  return images.flatMap((image) => (image.url === null ? [] : [{ name: image.name, frame: image.frame, url: image.url }]));
}

/** O nome do frame antes (`-1`) ou depois (`1`) do aberto; `null` na ponta. */
export function stepFrom(frames: readonly ViewerFrame[], name: string, delta: -1 | 1): string | null {
  const at = frames.findIndex((frame) => frame.name === name);
  return at < 0 ? null : (frames[at + delta]?.name ?? null);
}

/** Os links dos vizinhos do aberto (o de antes e o de depois), para carregar antes. */
export function neighbourUrls(frames: readonly ViewerFrame[], name: string | null): string[] {
  if (name === null) return [];
  const at = frames.findIndex((frame) => frame.name === name);
  if (at < 0) return [];
  return [frames[at - 1]?.url, frames[at + 1]?.url].filter((url): url is string => url !== undefined);
}

export interface ViewerCaption {
  /** `Frame 12` (ou o nome, no arquivo sem frame). */
  readonly title: string;
  /** `3 / 12`; `—` quando o frame aberto saiu da faixa (a faixa mostra os que chegaram por último). */
  readonly position: string;
  readonly hasPrevious: boolean;
  readonly hasNext: boolean;
}

/** O que o cabeçalho e as setas do visor dizem sobre o frame aberto. */
export function viewerCaption(frames: readonly ViewerFrame[], shown: ViewerFrame): ViewerCaption {
  const at = frames.findIndex((frame) => frame.name === shown.name);
  return {
    title: shown.frame === null ? shown.name : `Frame ${shown.frame}`,
    position: at < 0 ? `— / ${frames.length}` : `${at + 1} / ${frames.length}`,
    hasPrevious: at > 0,
    hasNext: at >= 0 && at < frames.length - 1,
  };
}

/**
 * O clique caiu NA imagem, ou no palco em volta dela? A imagem ocupa a caixa inteira com
 * `object-fit: contain` (cresce até caber, mesmo um render pequeno), então a caixa tem faixas vazias
 * dos lados ou em cima e embaixo — e o clique nelas fecha o visor, como o clique no resto do palco.
 * `x` e `y` são relativos à caixa; sem o tamanho da imagem (ainda carregando), conta como imagem.
 */
export function hitsPicture(box: { readonly width: number; readonly height: number }, picture: { readonly width: number; readonly height: number }, x: number, y: number): boolean {
  if (picture.width <= 0 || picture.height <= 0 || box.width <= 0 || box.height <= 0) return true;
  const scale = Math.min(box.width / picture.width, box.height / picture.height);
  const width = picture.width * scale;
  const height = picture.height * scale;
  const left = (box.width - width) / 2;
  const top = (box.height - height) / 2;
  return x >= left && x <= left + width && y >= top && y <= top + height;
}
