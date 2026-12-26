/**
 * AS REGRAS PURAS DOS NOMES DO UPSCALE (marco 10) — sem banco, para o navegador também (o zip de
 * imagens do job avulso é lido na tela antes de subir, `client/scene-file.ts`).
 */

/** As imagens que o upscayl-bin lê (e que entram no upscale). */
export const UPSCALE_IMAGE = /\.(png|jpe?g|webp)$/iu;

/**
 * As imagens da raiz de um zip que entram no job avulso, em ordem alfabética: sem pastas, sem os
 * arquivos escondidos (`.DS_Store`, `__MACOSX/`). Vazio: o zip não tem imagem na raiz.
 */
export function upscaleImagesOfZip(entries: readonly string[]): string[] {
  const names = entries
    .map((entry) => entry.replace(/\\/gu, '/'))
    .filter((name) => !name.endsWith('/') && !name.includes('/') && !name.startsWith('.') && UPSCALE_IMAGE.test(name));
  return [...new Set(names)].sort((a, b) => a.localeCompare(b, 'en'));
}

/** O nome que a imagem ganha depois do upscale: o mesmo, em PNG (`shot0001.jpg` → `shot0001.png`). */
export function upscaledName(name: string): string {
  return `${name.replace(/\.[^./]+$/u, '')}.png`;
}
