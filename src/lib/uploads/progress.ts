/**
 * AS PALAVRAS DO UPLOAD, para a tela — puras: o tamanho legível e a frase do andamento
 * ("Uploading 45% · 120 MB of 268 MB"). Em inglês: é o texto da tela.
 */

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

/** `268 MB`, `1.4 GB` (base 1024, uma casa a partir de GB). */
export function formatBytes(bytes: number): string {
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit >= 3 && value < 100 ? 1 : 0;
  return `${value.toFixed(digits)} ${UNITS[unit]}`;
}

/** A fração (0 a 1) do que já subiu. */
export function uploadFraction(loaded: number, total: number): number {
  return total <= 0 ? 0 : Math.min(1, Math.max(0, loaded / total));
}

/** `Uploading 45% · 120 MB of 268 MB` (e `Starting the upload…` antes de o servidor responder). */
export function uploadProgressLabel(loaded: number, total: number): string {
  if (total <= 0) return 'Starting the upload…';
  return `Uploading ${Math.floor(uploadFraction(loaded, total) * 100)}% · ${formatBytes(loaded)} of ${formatBytes(total)}`;
}
