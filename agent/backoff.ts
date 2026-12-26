/**
 * AS ESPERAS DO AGENTE — a espera crescente entre tentativas (o servidor caiu, a rede sumiu) e o
 * `sleep` que acorda na hora em que o agente precisa parar.
 *
 * A espera dobra a cada tentativa (1 s, 2 s, 4 s…) até um teto, com um pouco de sorteio (±20 %):
 * quando o servidor volta, as torres não batem nele todas no mesmo segundo.
 */

export interface BackoffOptions {
  /** A primeira espera. Padrão: 1 s. */
  readonly baseMs?: number;
  /** O teto. Padrão: 60 s. */
  readonly maxMs?: number;
  /** O sorteio, de 0 a 1 (0,2 = ±20 %). */
  readonly jitter?: number;
}

/** A espera antes da tentativa seguinte à de número `attempt` (1, 2, 3…). */
export function backoffDelay(attempt: number, options: BackoffOptions = {}, random: () => number = Math.random): number {
  const base = options.baseMs ?? 1000;
  const max = options.maxMs ?? 60_000;
  const jitter = options.jitter ?? 0.2;
  const raw = Math.min(max, base * 2 ** Math.max(0, attempt - 1));
  const spread = raw * jitter;
  return Math.round(Math.min(max, Math.max(0, raw - spread + random() * 2 * spread)));
}

/** Espera `ms`, ou menos se o sinal disparar. Nunca rejeita: quem chama confere o sinal. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve();
      return;
    }
    const finish = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, Math.max(0, ms));
    signal?.addEventListener('abort', finish, { once: true });
  });
}

export interface RetryOptions {
  /** O erro merece outra tentativa? (A rede e os 5xx, sim; um 409, não.) */
  readonly isRetryable: (error: unknown) => boolean;
  /** Para de tentar quando dispara (o agente vai sair): a última falha sobe. */
  readonly signal?: AbortSignal;
  /** Quantas tentativas no total. Padrão: sem limite. */
  readonly maxAttempts?: number;
  readonly backoff?: BackoffOptions;
  readonly onRetry?: (error: unknown, attempt: number, delayMs: number) => void;
}

/** Chama `fn` até dar certo, esperando cada vez mais entre as tentativas. */
export async function retry<T>(fn: () => Promise<T>, options: RetryOptions): Promise<T> {
  const maxAttempts = options.maxAttempts ?? Number.POSITIVE_INFINITY;
  // Uma função, e não `options.signal?.aborted` direto: o TypeScript não sabe que o sinal muda
  // durante o `await`.
  const stopping = (): boolean => options.signal?.aborted === true;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      if (!options.isRetryable(error) || attempt >= maxAttempts || stopping()) throw error;
      const delay = backoffDelay(attempt, options.backoff);
      options.onRetry?.(error, attempt, delay);
      await sleep(delay, options.signal);
      if (stopping()) throw error;
    }
  }
}
