/**
 * A COTA DO MCP (16/10/2026, a de outro app nosso): quantas chamadas por minuto cada credencial faz — 120 no total e
 * 20 que mexem em algo. Em memória, por processo: o Rende roda um só. A cota vive no MÓDULO de quem a cria
 * (`http.ts`): uma que renasce a cada request não é cota.
 */

export const MCP_CALLS_PER_MINUTE = 120;
export const MCP_WRITES_PER_MINUTE = 20;
const MINUTE_MS = 60_000;

export type RateVerdict = { readonly ok: true } | { readonly ok: false; readonly retryAfterSeconds: number };

export interface RateLimiter {
  check(key: string, now: Date): RateVerdict;
}

/** Janela deslizante: guarda a hora de cada chamada da chave dentro da janela. */
export function createMemoryRateLimiter(limit: number, windowMs: number): RateLimiter {
  const hits = new Map<string, number[]>();
  return {
    check(key, now) {
      const at = now.getTime();
      // As chaves do login são o que alguém digitou: sem esta faxina, um robô encheria a memória de emails inventados.
      if (hits.size > 10_000) for (const [other, times] of hits) if ((times.at(-1) ?? 0) <= at - windowMs) hits.delete(other);
      const kept = (hits.get(key) ?? []).filter((time) => time > at - windowMs);
      if (kept.length >= limit) {
        hits.set(key, kept);
        return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil(((kept[0] ?? at) + windowMs - at) / 1000)) };
      }
      kept.push(at);
      hits.set(key, kept);
      return { ok: true };
    },
  };
}

export interface McpQuota {
  readonly all: RateLimiter;
  readonly writes: RateLimiter;
}

export function createMcpQuota(): McpQuota {
  return { all: createMemoryRateLimiter(MCP_CALLS_PER_MINUTE, MINUTE_MS), writes: createMemoryRateLimiter(MCP_WRITES_PER_MINUTE, MINUTE_MS) };
}

/** A geral sempre; a de escrita só para quem escreve, e depois (`check` registra). */
export function checkMcpQuota(quota: McpQuota, key: string, isWrite: boolean, now: Date): RateVerdict {
  const all = quota.all.check(key, now);
  if (!all.ok || !isWrite) return all;
  return quota.writes.check(key, now);
}
