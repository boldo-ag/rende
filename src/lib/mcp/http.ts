/**
 * A PORTA HTTP DO MCP (16/10/2026, a de outro app nosso) — `POST /api/mcp`.
 *
 *  - UM SERVIDOR E UM TRANSPORTE POR REQUEST: o SDK recusa reuso, e é isso que deixa a pessoa certa quando
 *    várias usam o mesmo processo.
 *  - SEM SSE (`enableJsonResponse`): nenhuma ferramenta faz stream.
 *  - A ORIGEM é conferida aqui: sem `Origin` é servidor (a nuvem da Anthropic, o Claude Code) e passa; `Origin`
 *    estranho é navegador de outro site e leva 403.
 *  - O 401 diz ONDE se autenticar (`mcpChallenge`): sem isso o app do Claude não acha a Conta.
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';

import type { Db } from '@/lib/db/types';
import { APP_VERSION } from '@/lib/health';
import type { Storage } from '@/lib/storage/s3';

import { resolveMcpCaller, type ContaNoConector } from './caller';
import { canonicalOrigin, conectorDaConta, mcpChallenge } from './conector';
import { createMcpQuota } from './quota';
import { registerTools } from './tools';

/** A cota vive no MÓDULO: uma que renasce a cada request não é cota. */
const quota = createMcpQuota();

/**
 * Os limites de um pedido (24/12/2026, GHSA-46jr-4wx8-v453): o SDK novo só conta os itens quando alguém pede. A maior
 * entrada é uma receita de 200 mil letras (`save_recipe`), que é UM texto; nenhuma ferramenta recebe mais de dez itens.
 */
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_INPUT_ELEMENTS = 200;

function json(body: unknown, status: number, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });
}

function originAllowed(request: Request): boolean {
  const origin = request.headers.get('origin');
  return origin === null || origin === canonicalOrigin();
}

function unauthorized(error: string | null, description: string): Response {
  return json({ error: { code: 'UNAUTHORIZED', message: description } }, 401, { 'www-authenticate': mcpChallenge(error, description) });
}

export async function handleMcpRequest(request: Request, deps: { readonly db: Db; readonly storage?: Storage; readonly conta?: ContaNoConector; readonly now?: Date }): Promise<Response> {
  if (!originAllowed(request)) return json({ error: { code: 'FORBIDDEN', message: 'Origin not allowed.' } }, 403);
  if (request.method !== 'POST') return json({ error: { code: 'METHOD_NOT_ALLOWED', message: 'The MCP endpoint takes POST.' } }, 405, { allow: 'POST' });

  const resolution = await resolveMcpCaller(deps.db, request.headers, deps.now ?? new Date(), {
    ...(request.headers.get('x-request-id') === null ? {} : { requestId: request.headers.get('x-request-id') ?? undefined }),
    ...(deps.storage === undefined ? {} : { storage: deps.storage }),
    ...(deps.conta === undefined ? {} : { conta: deps.conta }),
  });
  if (!resolution.ok) {
    const { rejection } = resolution;
    // Sem credencial e com o conector pela Conta: o começo do OAuth, sem código de erro.
    if (rejection.kind === 'no-credential') return unauthorized(conectorDaConta() === null ? 'invalid_request' : null, 'This endpoint needs an Authorization header.');
    if (rejection.kind === 'invalid-token') return unauthorized('invalid_token', rejection.reason);
    // O token vale, mas o Rende recusa quem ele é: 403 (renovar não muda nada); o escopo que falta leva o desafio.
    return json({ error: { code: 'FORBIDDEN', message: rejection.reason } }, 403, rejection.detail === 'no-scope' ? { 'www-authenticate': mcpChallenge('insufficient_scope', rejection.reason) } : {});
  }

  const server = new McpServer({ name: 'rende', version: APP_VERSION }, { maxToolInputElements: MAX_INPUT_ELEMENTS });
  registerTools(server, () => resolution.caller, quota);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true, maxRequestBodySize: MAX_BODY_BYTES });
  await server.connect(transport);
  try {
    const response = await transport.handleRequest(request);
    void resolution.stamp();
    return response;
  } finally {
    await transport.close();
  }
}
