/**
 * `GET /install/linux` — o script de instalação e atualização do agente na torre Linux (17/11/2026), para o
 * `wget -qO- https://render.example.com/install/linux | sudo bash`. Público, como o do Windows: o script não tem
 * segredo nenhum, e o agente que ele baixa pede o token da máquina. O texto: `src/lib/agent/install-linux.ts`.
 */
import { installLinuxScript } from '@/lib/agent/install-linux';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request: Request): Response {
  // O endereço público (`AUTH_URL`): atrás do Caddy, o `request.url` é o de dentro do container.
  const server = new URL(process.env['AUTH_URL'] ?? request.url).origin;
  return new Response(installLinuxScript(server), {
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
