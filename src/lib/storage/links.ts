/**
 * OS LINKS DE LEITURA DO PAINEL — o thumb do job e os frames PNG que já saíram, como `<img>` que o
 * navegador busca direto no R2.
 *
 * Cada link é de UM objeto, só de leitura e curto (`IMAGE_URL_SECONDS`), e só sai para quem é dono
 * do job ou ADMIN (quem chama confere, com `canManageJob`). A resposta declara o tipo de imagem,
 * seja o que for que ficou gravado (a trava de outro app nosso: nada do bucket é executado pelo navegador).
 *
 * As telas se atualizam a cada 5 s enquanto o job anda: com `stableFor`, a URL sai IGUAL dentro da
 * mesma janela de 5 min, e o navegador reusa a imagem do cache em vez de baixá-la de novo.
 */

import { outputContentType } from './keys';
import type { Storage } from './s3';

/** Quanto vale um link de imagem do painel. */
export const IMAGE_URL_SECONDS = 900;

/** A janela em que o link sai igual (a folga: `IMAGE_URL_SECONDS` ≥ 2 × esta). */
export const IMAGE_URL_STEP = 300;

/** O link de leitura de uma imagem do bucket, ou `null` (sem bucket, ou sem chave). */
export async function imageUrl(storage: Storage | undefined, key: string | null): Promise<string | null> {
  if (storage === undefined || key === null) return null;
  return storage.signGet(key, { expiresIn: IMAGE_URL_SECONDS, stableFor: IMAGE_URL_STEP, contentType: outputContentType(key) });
}

/**
 * O link da miniatura de um frame (16/10/2026, `src/lib/jobs/frame-preview.ts`): do painel, não do R2, e o
 * mesmo para sempre — o navegador baixa uma vez e guarda.
 */
export function previewPath(jobNumber: number, outputId: string): string {
  return `/api/jobs/${jobNumber}/previews/${outputId}`;
}
