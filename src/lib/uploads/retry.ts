/**
 * QUANDO O UPLOAD TENTA DE NOVO ("retoma se cair", a especificação do marco 4) — as contas puras;
 * quem espera e tenta é `src/lib/client/upload.ts`. Copiado de outro app nosso
 * (`src/lib/files/upload-retry.ts`, 13/10/2026), sem mudança.
 *
 * Sem internet, o upload ESPERA ela voltar, sem gastar tentativa (o Wi-Fi que cai no meio de uma
 * cena de 20 GB não perde o que já subiu). Com internet e erro, tenta de novo esperando cada vez
 * mais — 1 s, 2 s, 4 s… até 30 s —, umas 8 vezes (um minuto e meio): o que cobre o painel fora do ar
 * no meio de um deploy e a rede que diz que está ligada mas não está.
 */

export const UPLOAD_ATTEMPTS = 8;
const MAX_DELAY_MS = 30_000;

/** A espera depois da tentativa `attempt` (1, 2, 3…) que falhou. */
export function retryDelayMs(attempt: number): number {
  return Math.min(MAX_DELAY_MS, 1000 * 2 ** Math.max(0, attempt - 1));
}

/**
 * Vale tentar de novo? A rede que caiu (`null`: nem chegou resposta), o servidor ocupado ou fora do
 * ar (5xx, 408, 429) sim. A recusa do app (os outros 4xx: sem permissão, upload cancelado) não —
 * tentar de novo daria a mesma resposta.
 */
export function retryable(status: number | null): boolean {
  return status === null || status >= 500 || status === 408 || status === 429;
}
