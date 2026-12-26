/**
 * O PREVIEW DO `.c4d` — o JPEG que o Cinema 4D guarda no começo do arquivo (o mesmo do Quick Look e
 * do "Open Recent"), lido SEM o C4D: no navegador, na hora em que o artista solta a cena. Puro: só
 * bytes.
 *
 * O formato, visto em cenas salvas pela tela do C4D e pelo `c4dpy` (13/10/2026):
 *
 *   bytes 0–7    `QC4DC4D6` (a assinatura do .c4d)
 *   byte  40     0x81 (o marcador do bloco do preview)
 *   bytes 41–44  o tamanho do JPEG, inteiro de 32 bits big-endian
 *   byte  45     o JPEG (`FF D8 FF` … `FF D9`), com exatamente aquele tamanho
 *
 * A cena salva sem tela (o `c4dpy`, sem preview desenhado) não tem o bloco: aí não há thumb, e tudo
 * bem — o envio segue sem ele. Mais para dentro do arquivo há outros JPEGs com o mesmo marcador (o
 * preview de cada material): por isso a leitura é SÓ no byte 40, e nunca uma busca.
 */

/** Onde o JPEG começa. */
export const C4D_PREVIEW_OFFSET = 45;

/** O maior preview aceito (os de verdade têm dezenas de KB). */
export const MAX_C4D_PREVIEW_BYTES = 2 * 1024 * 1024;

const SIGNATURE = [0x51, 0x43, 0x34, 0x44]; // "QC4D"
const MARKER_AT = 40;
const MARKER = 0x81;

/**
 * O tamanho do JPEG do preview, lido dos primeiros 45 bytes do `.c4d`; `null` quando o arquivo não é
 * um `.c4d` com preview (assinatura, marcador ou tamanho fora do lugar).
 */
export function c4dPreviewLength(head: Uint8Array): number | null {
  if (head.length < C4D_PREVIEW_OFFSET) return null;
  if (SIGNATURE.some((byte, i) => head[i] !== byte)) return null;
  if (head[MARKER_AT] !== MARKER) return null;
  const length = (((head[41] ?? 0) << 24) >>> 0) + ((head[42] ?? 0) << 16) + ((head[43] ?? 0) << 8) + (head[44] ?? 0);
  return length >= 4 && length <= MAX_C4D_PREVIEW_BYTES ? length : null;
}

/** Quantos bytes do começo do `.c4d` bastam para tirar o preview (`null`: não tem). */
export function c4dPreviewEnd(head: Uint8Array): number | null {
  const length = c4dPreviewLength(head);
  return length === null ? null : C4D_PREVIEW_OFFSET + length;
}

/**
 * O JPEG do preview, a partir do começo do `.c4d` (pelo menos `c4dPreviewEnd` bytes), ou `null`.
 * Confere o começo (`FF D8 FF`) e o fim (`FF D9`) do JPEG: um bloco que não é JPEG não vira thumb.
 */
export function extractC4dPreview(bytes: Uint8Array): Uint8Array | null {
  const end = c4dPreviewEnd(bytes);
  if (end === null || bytes.length < end) return null;
  const jpeg = bytes.subarray(C4D_PREVIEW_OFFSET, end);
  const starts = jpeg[0] === 0xff && jpeg[1] === 0xd8 && jpeg[2] === 0xff;
  const ends = jpeg[jpeg.length - 2] === 0xff && jpeg[jpeg.length - 1] === 0xd9;
  return starts && ends ? jpeg.slice() : null;
}
