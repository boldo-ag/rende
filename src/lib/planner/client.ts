/**
 * O RENDE LÊ O PLANNER (marco 12, 21/10/2026) — pelo MCP dele (`/api/mcp`, sem sessão, a resposta em JSON), com
 * um token do Planner só de leitura (`project:read`) no `.env` do servidor:
 *
 *   PLANNER_MCP_URL=https://planner.example.com/api/mcp
 *   PLANNER_MCP_TOKEN=planner_…
 *
 * Sem os dois, o filtro do Planner fica desligado: os alertas de lentidão vão só para a lista (INFO), sem aviso.
 * Uma chamada só: `list_projects` (a fase de agora e a próxima entrega de cada projeto). O `fetch` é injetável:
 * o teste não usa rede.
 */

import { z } from 'zod';

export interface PlannerConfig {
  readonly url: string;
  readonly token: string;
}

export function plannerFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): PlannerConfig | null {
  const url = env['PLANNER_MCP_URL']?.trim() ?? '';
  const token = env['PLANNER_MCP_TOKEN']?.trim() ?? '';
  return url === '' || token === '' ? null : { url, token };
}

const DateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);

/** Um projeto como o `list_projects` do Planner devolve (só o que o Rende usa; o resto passa). */
export const PlannerProjectRow = z.object({
  code: z.string().min(1),
  name: z.string().min(1),
  jobCode: z.string().nullable().optional(),
  status: z.string(),
  currentPhase: z.object({ label: z.string(), endDate: DateOnly.nullable().optional() }).nullable().optional(),
  nextDelivery: z.object({ label: z.string(), date: DateOnly.nullable().optional() }).nullable().optional(),
});
export type PlannerProjectRow = z.infer<typeof PlannerProjectRow>;

export class PlannerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlannerError';
  }
}

const RpcResponse = z.object({
  result: z.object({ content: z.array(z.object({ type: z.string(), text: z.string().optional() })).optional(), isError: z.boolean().optional() }).optional(),
  error: z.object({ message: z.string() }).optional(),
});

/** Uma ferramenta do MCP do Planner; devolve o JSON que ela escreveu no texto. */
export async function callPlanner(config: PlannerConfig, tool: string, args: Record<string, unknown>, fetchImpl: typeof fetch = fetch): Promise<unknown> {
  const response = await fetchImpl(config.url, {
    method: 'POST',
    headers: { authorization: `Bearer ${config.token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new PlannerError(`Planner answered ${response.status} to ${tool}.`);
  const raw = await response.text();
  // Sem `enableJsonResponse`, a resposta viria em SSE: a última linha `data:` é o JSON.
  const body = raw.trimStart().startsWith('{') ? raw : (raw.split('\n').filter((line) => line.startsWith('data:')).pop()?.slice(5) ?? '');
  const parsed = RpcResponse.safeParse(JSON.parse(body));
  if (!parsed.success) throw new PlannerError(`Planner sent something unexpected for ${tool}.`);
  if (parsed.data.error !== undefined) throw new PlannerError(`Planner: ${parsed.data.error.message}`);
  const text = parsed.data.result?.content?.find((item) => item.type === 'text')?.text ?? '';
  if (parsed.data.result?.isError === true) throw new PlannerError(`Planner refused ${tool}: ${text.slice(0, 200)}`);
  return JSON.parse(text) as unknown;
}

/** Os projetos do Planner. Um projeto que não bate com o formato é deixado de fora (e não derruba os outros). */
export async function fetchPlannerProjects(config: PlannerConfig, fetchImpl: typeof fetch = fetch): Promise<PlannerProjectRow[]> {
  const out = await callPlanner(config, 'list_projects', {}, fetchImpl);
  if (!Array.isArray(out)) throw new PlannerError('Planner list_projects did not return a list.');
  return out.flatMap((row) => {
    const parsed = PlannerProjectRow.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  });
}
