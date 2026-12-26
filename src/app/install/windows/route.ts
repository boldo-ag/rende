/**
 * `GET /install/windows` — o script de instalação e atualização do agente na torre (marco 6), para o
 * `irm https://render.example.com/install/windows | iex` do PowerShell de administrador. Público: o
 * script não tem segredo nenhum, e o `.exe` que ele baixa pede o token da máquina
 * (`/api/agent/download/windows`). O texto: `src/lib/agent/install-windows.ts`.
 */
import { installWindowsScript } from '@/lib/agent/install-windows';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request: Request): Response {
  // O endereço público (`AUTH_URL`): atrás do Caddy, o `request.url` é o de dentro do container.
  const server = new URL(process.env['AUTH_URL'] ?? request.url).origin;
  return new Response(installWindowsScript(server), {
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
