/**
 * `/connections` — "Use Rende in Claude" (16/10/2026): o token pessoal do Claude Code e o endereço do conector
 * do app do Claude (o MCP, `src/lib/mcp/`). Cada pessoa vê só os tokens dela. O desenho mora em
 * `src/components/connections/claude-connections.tsx`.
 */

import type { Metadata } from 'next';

import { ClaudeConnections } from '@/components/connections/claude-connections';
import { PAGE_TITLE } from '@/components/ui/classes';
import { listApiTokens } from '@/lib/auth/api-token';
import { ago } from '@/lib/jobs/labels';
import { conectorDaConta, connectorUrl } from '@/lib/mcp/conector';
import { requestCtx } from '@/lib/server/api';

export const metadata: Metadata = { title: 'Use Rende in Claude' };

export default async function ConnectionsPage() {
  const ctx = await requestCtx();
  const tokens = (await listApiTokens(ctx)).map((token) => ({ id: token.id, name: token.name, prefix: token.prefix, created: ago(token.createdAt, ctx.now), lastUsed: token.lastUsedAt === null ? 'never' : ago(token.lastUsedAt, ctx.now) }));
  return (
    <div className="mx-auto flex w-full max-w-[880px] flex-col gap-[20px] px-[16px] pb-[48px] pt-[16px] sm:px-[28px]">
      <div className="flex flex-col gap-[6px]">
        <h1 className={PAGE_TITLE}>Use Rende in Claude</h1>
        <p className="m-0 fs-12.5 leading-[1.5] text-fg-secondary">Ask Claude how your jobs and the machines are doing, and let it pause, resume, change the priority and render frames again. Admins can also turn cloud machines on and off.</p>
      </div>
      <ClaudeConnections tokens={tokens} connector={conectorDaConta() !== null} url={connectorUrl() ?? '/api/mcp'} />
    </div>
  );
}
