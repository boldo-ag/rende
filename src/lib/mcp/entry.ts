/**
 * A entrada da rota `/api/mcp` (16/10/2026): o banco e o bucket do processo, que a rota não alcança (a fronteira
 * de camada). A regra mora em `http.ts`, que o teste chama com o banco dele.
 */

import { db } from '@/lib/db/client';
import { serverStorage } from '@/lib/storage/server';

import { handleMcpRequest } from './http';

export function mcpEntry(request: Request): Promise<Response> {
  const storage = serverStorage();
  return handleMcpRequest(request, { db, ...(storage === undefined ? {} : { storage }) });
}
