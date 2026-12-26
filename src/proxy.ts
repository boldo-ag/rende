/**
 * A tranca da borda (`proxy.ts` — o que o Next 16 chamava de `middleware.ts`): nada de `/jobs`
 * aparece para quem não tem sessão. O mesmo desenho de outro app nosso e do Planner, e o mesmo contrato:
 *
 *   PROXY        = "tem cara de quem está logado?" — barato, roda em todo request, e serve
 *                  para redirecionar em vez de mostrar uma tela quebrada.
 *   AUTORIZAÇÃO  = `getSessionUser()` no layout `(app)` e `requireSessionUser()` nas rotas. É
 *                  ali que a sessão é lida do banco de verdade.
 *
 * Ele NÃO valida a sessão: ela é de banco, e um `SELECT` não roda aqui. Um cookie forjado passa
 * daqui e morre na próxima camada, sem ver dado. Por isso ele aceita os dois nomes do cookie do
 * pacote da Conta (`__Host-rende-session` e `rende-session-rende`): quem escolhe o nome que vale é a
 * leitura de verdade.
 *
 * Duas coisas a mais que outro app nosso não tem aqui: a API do agente (`/api/agent/`) passa sem cookie
 * e é trancada pelo token dentro de cada rota; e a ESCRITA do painel (`POST`/`PATCH`… em `/api/`)
 * com `Origin` de fora leva 403 antes de tudo (`src/lib/auth/origin.ts`). As rotas da Conta
 * (`/api/conta/`) ficam fora das duas travas, como em outro app nosso: a volta do login chega sem cookie, e
 * a Conta chama o back-channel e os avisos de servidor para servidor (o pacote confere a assinatura).
 *
 * Saíram de outro app nosso as portas públicas do link do cliente (`/s/`, `/me/`) e do MCP. A trava de versão do app
 * desktop voltou com o app (16/10/2026): um app mais velho que `RENDE_DESKTOP_MIN_VERSION` leva 426, e a troca do
 * código do login dele (`/api/desktop/token`) é pública.
 */

import { NextResponse, type NextRequest } from 'next/server';

import { originAllowed } from '@/lib/auth/origin';
import { CLIENT_HEADER } from '@/lib/client/desktop-bridge';
import { desktopGate } from '@/lib/desktop/version-gate';
import { SESSION_COOKIE_NAMES } from '@/lib/auth/session-cookie';

/**
 * O que abre sem sessão. `/api/health` é de quem não tem sessão por natureza: o HEALTHCHECK do
 * container e o monitor externo.
 *
 * `/api/agent/` é a API do agente de render: a máquina não tem cookie, tem token. Ela passa AQUI
 * e é trancada DENTRO — cada rota exige o `Authorization: Bearer rende_m_…` antes de ler o corpo
 * (`src/lib/agent/request.ts`). PREFIXO-COM-BARRA de propósito: `/api/agentes` não abre.
 */
/**
 * `/api/conta/` é o login pela Conta (`src/app/api/conta/[rota]/route.ts`): a volta do login
 * chega sem cookie, e a Conta chama o back-channel e os avisos sem cookie nenhum. `/access-denied` é
 * para onde o pacote manda quem a Conta deixou passar e o Rende não.
 *
 * `/install/` é o script de instalação do agente na torre (marco 6, o `irm … | iex`): não tem
 * segredo, e o `.exe` que ele baixa passa pela API do agente, com token.
 */
/**
 * `/setup`, `/link/` e `/api/auth/` são o login próprio (etapa 8b, `src/lib/auth/local.ts`): quem chega ali ainda não
 * entrou. Com a Conta ligada, todas respondem 404. As escritas passam pela trava de origem como as do painel.
 */
/**
 * `/api/mcp` é o MCP do Rende (16/10/2026): o Claude chega sem cookie, com o token no `Authorization`, e a rota o
 * confere lá dentro (`src/lib/mcp/`). EXATO, nunca prefixo: `startsWith('/api/mcp')` abriria `/api/mcp-admin`. A
 * ficha do conector (RFC 9728, `/.well-known/oauth-protected-resource`) o Claude pede sem cookie depois do 401.
 */
const PUBLIC_PREFIXES: readonly string[] = ['/signin', '/access-denied', '/link/', '/api/auth/', '/api/health/', '/api/agent/', '/api/conta/', '/install/', '/.well-known/oauth-protected-resource'];

/**
 * As mesmas rotas sem a barra final. `/source` e `/third-party-notices.txt` são os avisos de licença (26/12/2026): o login
 * já os mostra. `/source` só existe na cópia pública.
 */
const PUBLIC_EXACT: ReadonlySet<string> = new Set(['/source', '/third-party-notices.txt', '/setup', '/signin', '/access-denied', '/api/health', '/api/conta', '/api/desktop/token', '/api/mcp']);

/** O que fica fora da trava de origem: quem escreve aqui não é o navegador de alguém logado no painel. */
// O app desktop chama a troca do código e a saída do processo dele, sem `Origin` de página (16/10/2026).
const ORIGIN_EXEMPT_PREFIXES: readonly string[] = ['/api/agent/', '/api/conta/', '/api/desktop/token', '/api/desktop/signout'];

function isPublic(pathname: string): boolean {
  if (PUBLIC_EXACT.has(pathname)) return true;
  return PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

function hasSessionCookie(request: NextRequest): boolean {
  return SESSION_COOKIE_NAMES.some((name) => request.cookies.has(name));
}

/** Os métodos que escrevem. */
const UNSAFE_METHODS: ReadonlySet<string> = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * A ESCRITA DO PAINEL vem da própria origem (`src/lib/auth/origin.ts`, a trava do MCP de outro app nosso):
 * um `POST` de navegador traz `Origin`, e ele tem que ser o do `AUTH_URL`. Ficam de fora o agente
 * (ele não tem cookie para alguém roubar: o token vai no cabeçalho) e a Conta (o back-channel e os
 * avisos vêm do servidor dela, assinados; o "Sign out" é um formulário do próprio Rende).
 */
function crossOriginWrite(request: NextRequest, pathname: string): boolean {
  if (!UNSAFE_METHODS.has(request.method) || !pathname.startsWith('/api/')) return false;
  if (ORIGIN_EXEMPT_PREFIXES.some((prefix) => pathname.startsWith(prefix))) return false;
  // O MCP confere a origem lá dentro (`src/lib/mcp/http.ts`): sem `Origin` é o Claude, e passa.
  if (pathname === '/api/mcp') return false;
  return !originAllowed(request.headers.get('origin'), process.env['AUTH_URL']);
}

/** Os cabeçalhos de segurança moram no código, e não no Traefik (o mesmo conjunto de outro app nosso). */
const SECURITY_HEADERS: ReadonlyArray<readonly [string, string]> = [
  ['X-Content-Type-Options', 'nosniff'],
  ['Referrer-Policy', 'strict-origin-when-cross-origin'],
  ['Permissions-Policy', 'accelerometer=(), autoplay=(), camera=(), display-capture=(), geolocation=(), gyroscope=(), microphone=(), payment=(), usb=()'],
  ['Cross-Origin-Opener-Policy', 'same-origin'],
];

function withSecurityHeaders(response: NextResponse): NextResponse {
  for (const [name, value] of SECURITY_HEADERS) response.headers.set(name, value);
  response.headers.delete('X-Powered-By');
  return response;
}

/**
 * O `x-request-id`, gerado AQUI e em nenhum outro lugar. Gerado, nunca herdado: aceitar um de
 * fora deixaria quem chama embaralhar a correlação dos logs.
 */
function forward(request: NextRequest): NextResponse {
  const headers = new Headers(request.headers);
  headers.set('x-request-id', crypto.randomUUID());
  return withSecurityHeaders(NextResponse.next({ request: { headers } }));
}

export default function proxy(request: NextRequest): NextResponse {
  const { pathname, search } = request.nextUrl;

  // O app desktop velho demais (16/10/2026): 426 com o endereço do download, e o app mostra a tela de atualizar.
  const gate = pathname.startsWith('/api/health') ? null : desktopGate(request.headers.get(CLIENT_HEADER), process.env['RENDE_DESKTOP_MIN_VERSION'], `${process.env['AUTH_URL'] ?? ''}/desktop`);
  if (gate !== null) return withSecurityHeaders(NextResponse.json(gate.body, { status: gate.status }));

  if (crossOriginWrite(request, pathname)) {
    return withSecurityHeaders(NextResponse.json({ error: { code: 'FORBIDDEN', message: 'Origin not allowed.' } }, { status: 403 }));
  }

  if (isPublic(pathname) || hasSessionCookie(request)) return forward(request);

  // A rota de API responde 401 em JSON; redirecionar um `fetch` para HTML de login é como um
  // cliente acaba tentando fazer `JSON.parse` numa página inteira.
  if (pathname.startsWith('/api/')) {
    return withSecurityHeaders(
      NextResponse.json(
        { error: { code: 'UNAUTHORIZED', message: 'You need to sign in to do that.', hint: 'Sign in to Rende first.' } },
        { status: 401 },
      ),
    );
  }

  const url = request.nextUrl.clone();
  url.pathname = '/signin';
  url.search = '';
  url.searchParams.set('callbackUrl', `${pathname}${search}`);
  return withSecurityHeaders(NextResponse.redirect(url));
}

/**
 * O `matcher` existe para o proxy NÃO rodar em asset estático. As rotas públicas continuam sendo
 * decididas no código acima, e não no regex.
 */
export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|icon.png|apple-icon.png|fonts/|images/|robots.txt|sitemap.xml|.*\\.(?:svg|png|jpg|jpeg|gif|webp|avif|ico|woff|woff2|ttf|otf|css|js|map)$).*)',
  ],
};
