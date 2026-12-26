/**
 * `/api/mcp` — o MCP do Rende (16/10/2026): o Claude Code (com o token pessoal) e o app do Claude (pela Conta
 * Acme) leem os jobs e as máquinas, pausam, mudam prioridade, mandam "Render again" e ligam e desligam máquina
 * na nuvem. PÚBLICA no `src/proxy.ts` e autenticada lá dentro, pelo header: a nuvem da Anthropic não tem cookie.
 * A regra mora em `src/lib/mcp/`.
 */
import { mcpEntry } from '@/lib/mcp/entry';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function POST(request: Request): Promise<Response> {
  return mcpEntry(request);
}

/** GET e DELETE (sessão e stream) este servidor não usa: 405. */
export function GET(request: Request): Promise<Response> {
  return mcpEntry(request);
}

export function DELETE(request: Request): Promise<Response> {
  return mcpEntry(request);
}
