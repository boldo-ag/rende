/**
 * A TRAVA das ferramentas de desenvolvimento (`scripts/dev-session.ts`, `dev-machine.ts`,
 * `dev-job.ts`, `fake-agent.ts` e o setup do `npm run test:db`): elas só mexem num banco desta
 * máquina.
 *
 * outro app nosso conferia com uma expressão regular sobre o texto da URL. Aqui a URL é lida de verdade
 * (`new URL`), e o host tem que ser exatamente o loopback — `localhost`, `127.0.0.1` ou `::1`.
 * Um `localhost.algum-lugar.com` ou um `?host=localhost` na query não passam.
 */

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** `true` só quando a connection string aponta para um Postgres desta máquina. */
export function isLocalDatabaseUrl(databaseUrl: string | undefined): boolean {
  if (databaseUrl === undefined || databaseUrl.trim() === '') return false;
  let url: URL;
  try {
    url = new URL(databaseUrl);
  } catch {
    return false;
  }
  if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') return false;
  // O `pg` também aceita o host na query (`?host=`), e ele venceria o da URL: recusar.
  if (url.searchParams.has('host')) return false;
  return LOOPBACK.has(url.hostname.toLowerCase());
}

/**
 * As duas travas de toda ferramenta de desenvolvimento (`dev:machine`, `dev:job`, `fake-agent`, o
 * setup do `test:db`), redundantes de propósito: nada de `NODE_ENV=production`, e a `DATABASE_URL`
 * apontando para um Postgres desta máquina. Lança com a frase de quem recusou.
 */
export function assertLocalDevelopment(tool: string, env: Readonly<Record<string, string | undefined>>): string {
  const databaseUrl = env['DATABASE_URL'];
  if (databaseUrl === undefined || databaseUrl.trim() === '') {
    throw new Error(`${tool}: DATABASE_URL is not set. Copy .env.example to .env first.`);
  }
  if (env['NODE_ENV'] === 'production') throw new Error(`${tool} refuses to run with NODE_ENV=production.`);
  if (!isLocalDatabaseUrl(databaseUrl)) {
    throw new Error(`${tool} only runs against a database on this machine (localhost, 127.0.0.1 or ::1). DATABASE_URL points elsewhere. This guard is deliberate.`);
  }
  return databaseUrl;
}

/** O endereço é desta máquina (`http://localhost:3005`)? É a trava do agente de mentira. */
export function isLoopbackUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && LOOPBACK.has(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}
