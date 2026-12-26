/**
 * O CONECTOR DO CLAUDE PELA CONTA (16/10/2026, o de outro app nosso) — quem somos, no fio.
 *
 * O app do Claude (o site, o app de Mac e de Windows, o celular) não leva header: ele conecta por OAuth, e quem
 * faz o OAuth é a Conta. A pessoa cola o endereço (`<origem>/api/mcp`), clica em Connect, entra com a
 * Conta, e o Claude chega aqui com um token DELA — um JWT com `aud` = o `/api/mcp` exato e os escopos do Rende.
 *
 *   1. bate no `/api/mcp` sem token e leva 401 com `WWW-Authenticate: Bearer resource_metadata="…"`;
 *   2. lê a ficha do recurso (RFC 9728, `/.well-known/oauth-protected-resource`): "quem manda em mim é a Conta";
 *   3. faz o OAuth com a Conta e volta com o token, que `src/lib/auth/conta-token.ts` confere.
 *
 * Antes, a CONTA precisa conhecer este recurso: o `CONTA_RECURSOS_MCP` dela (`<origem>/api/mcp rende:read
 * rende:write`) e o MCP ligado para o app `rende`, lá na Conta. Sem isso o Claude chega lá e ela
 * recusa — e o token pessoal (`rende_p_…`, o do Claude Code) continua valendo.
 */

import { metadadosDoRecurso, type ConfigDoMcp } from '@/lib/auth/conta-porta';

export const MCP_PATH = '/api/mcp';
/** O caminho da ficha, fixo pela RFC 9728 — fora de `/api/`, e por isso na lista pública do `src/proxy.ts`. */
export const PROTECTED_RESOURCE_METADATA_PATH = '/.well-known/oauth-protected-resource';

/** Os escopos do Rende: ler (jobs, máquinas, custo) e mexer (pausar, prioridade, Render again, a nuvem). */
export const MCP_SCOPES = ['rende:read', 'rende:write'] as const;
export type McpScope = (typeof MCP_SCOPES)[number];

/** A origem canônica (`AUTH_URL`), sem barra final. */
export function canonicalOrigin(): string | null {
  const raw = process.env['AUTH_URL']?.trim();
  if (raw === undefined || raw === '') return null;
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

/** O endereço que a pessoa cola no Claude: `<origem>/api/mcp`. */
export function connectorUrl(): string | null {
  const origin = canonicalOrigin();
  return origin === null ? null : `${origin}${MCP_PATH}`;
}

/** O conector pela Conta: a config que o pacote confere, ou `null` (falta o endereço ou o emissor). */
export function conectorDaConta(): ConfigDoMcp | null {
  const origin = canonicalOrigin();
  const issuer = process.env['CONTA_ISSUER']?.trim() ?? '';
  if (origin === null || issuer === '') return null;
  return { issuer, recurso: `${origin}${MCP_PATH}`, urlDaFicha: `${origin}${PROTECTED_RESOURCE_METADATA_PATH}`, escopos: [...MCP_SCOPES], nome: 'Rende' };
}

/** A ficha do recurso, ou `null`. Com o `offline_access`: sem ele o conector cairia a cada 10 min. */
export function protectedResourceMetadata(): ReturnType<typeof metadadosDoRecurso> | null {
  const cfg = conectorDaConta();
  return cfg === null ? null : metadadosDoRecurso(cfg);
}

/**
 * O `WWW-Authenticate` de um 401 do `/api/mcp`: ONDE se autenticar (`resource_metadata`). Sem credencial, sem
 * código de erro (é o começo do OAuth); token ruim ou vencido, `invalid_token` (o Claude renova).
 */
export function mcpChallenge(error: string | null, description: string): string {
  const cfg = conectorDaConta();
  const parts = cfg === null ? [] : [`resource_metadata="${cfg.urlDaFicha}"`, `scope="${[...cfg.escopos, 'offline_access'].join(' ')}"`];
  // O cabeçalho HTTP só leva ASCII: um "…" na frase derrubaria a resposta inteira.
  if (error !== null) parts.push(`error="${error}"`, `error_description="${description.replace(/"/g, "'").replace(/…/gu, '...').replace(/[^\x20-\x7e]/gu, '')}"`);
  return parts.length === 0 ? 'Bearer' : `Bearer ${parts.join(', ')}`;
}

/** O comando do Claude Code, com o token pessoal. */
export function claudeCodeCommand(url: string): string {
  return `claude mcp add --scope user --transport http rende ${url} --header "Authorization: Bearer <your rende_p_ token>"`;
}
