/**
 * Cria uma sessão de desenvolvimento sem passar pela Conta (porte do script de outro app nosso).
 *
 * POR QUE ISTO EXISTE
 * O login é só pela Conta, de propósito. Mas no Mac a Conta não está ligada (as variáveis
 * `CONTA_*` ficam vazias), e um agente (ou um teste de ponta a ponta) não atravessa a tela de
 * login da Conta. Sem isto ninguém consegue ABRIR as telas autenticadas para olhar, e a única
 * verificação possível vira teste unitário.
 *
 * A saída é uma sessão de verdade: uma linha em `SessaoConta` e o cookie que aponta para ela,
 * exatamente o que o pacote da Conta (uma pasta que não vem neste repositório) criaria depois do login: o id da
 * linha é o SHA-256 do valor do cookie, os papéis são os da Conta (`admin`, `artista`) e o nome do
 * cookie é o do pacote (`rende-session-rende` em http). O valor só aparece aqui, no terminal.
 * Nenhuma rota nova, nenhum bypass, nenhum caminho de autenticação paralelo. Vale com a Conta
 * desligada (quem lê é `src/lib/auth/sessions.ts`, só fora de produção) e com ela ligada (quem lê
 * é o pacote).
 *
 * Uma diferença, de propósito (a mesma de outro app nosso): a sessão sai "conferida" até 2100. Com a Conta
 * ligada, o pacote pergunta a ela de 10 em 10 minutos se a pessoa ainda pode entrar — e esta
 * pessoa não existe lá. Com a data no futuro, ele não pergunta.
 *
 * NUNCA vai para produção: aborta se `NODE_ENV === 'production'` ou se a `DATABASE_URL` não
 * apontar para um Postgres desta máquina (`src/lib/dev/local-database.ts`). As duas travas são
 * redundantes de propósito.
 *
 * O cookie só é IMPRESSO, nunca gravado em arquivo: outro app nosso grava `.dev-sessions/*.json` para o
 * Playwright, mas aqui essa pasta ainda não está no `.gitignore`.
 *
 * Uso:
 *   npm run dev:session                                     # admin@example.com, ADMIN
 *   npm run dev:session -- --email x@example.com --role ARTIST
 *   npm run dev:session -- --all                            # um de cada papel
 */
import 'dotenv/config';

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, type Role } from '@prisma/client';

import { contaRoleOf } from '../src/lib/auth/session-roles';
import { sessionCookieName } from '../src/lib/auth/session-cookie';
import { openSession } from '../src/lib/auth/sessions';
import { isLocalDatabaseUrl } from '../src/lib/dev/local-database';

// ─────────────────────────────── travas ───────────────────────────────

const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) {
  throw new Error('DATABASE_URL is not set. Copy .env.example to .env first.');
}
if (process.env.NODE_ENV === 'production') {
  throw new Error('dev-session refuses to run with NODE_ENV=production.');
}
if (!isLocalDatabaseUrl(DATABASE_URL)) {
  throw new Error(
    'dev-session only runs against a database on this machine (localhost, 127.0.0.1 or ::1).\n' +
      'DATABASE_URL points elsewhere. This guard is deliberate.',
  );
}

// ─────────────────────────────── argumentos ───────────────────────────────

const argv = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};

const ALL_ROLES: readonly Role[] = ['ADMIN', 'ARTIST'];
const wantsAll = argv.includes('--all');

const APP_URL = (process.env.AUTH_URL ?? 'http://localhost:3005').replace(/\/+$/u, '');
const COOKIE_NAME = sessionCookieName(APP_URL);
const SECURE = APP_URL.startsWith('https://');

/** Marca as sessões deste script: rodar de novo troca as dele, e só as dele. */
const DEV_AGENT = 'dev-session';

/** Ver o cabeçalho: a sessão de desenvolvimento não pergunta à Conta. */
const NEVER_RECHECK = new Date('2100-01-01T00:00:00Z');

// ─────────────────────────────── execução ───────────────────────────────

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DATABASE_URL }) });

type Planted = { email: string; role: Role; token: string; expiraEm: Date };

async function plant(email: string, role: Role): Promise<Planted> {
  // O `contaSub` do User fica como está: um login de verdade pela Conta, depois, liga pelo email.
  // Um sub inventado aqui faria esse login voltar com "conta diferente".
  const user = await prisma.user.upsert({
    where: { email },
    update: { role, disabledAt: null },
    create: { email, role, name: email.split('@')[0] ?? email },
  });

  await prisma.sessaoConta.deleteMany({ where: { userId: user.id, userAgent: DEV_AGENT } });

  const { token, expiraEm } = await openSession(
    prisma,
    {
      userId: user.id,
      contaSub: user.contaSub ?? `dev:${email}`,
      papeis: [contaRoleOf(role)],
      statusConferidoEm: NEVER_RECHECK,
      userAgent: DEV_AGENT,
    },
    new Date(),
  );
  return { email, role, token, expiraEm };
}

async function main(): Promise<void> {
  const targets: Array<{ email: string; role: Role }> = wantsAll
    ? ALL_ROLES.map((role) => ({ email: `${role.toLowerCase()}@example.com`, role }))
    : [{ email: (flag('email') ?? 'admin@example.com').trim().toLowerCase(), role: (flag('role')?.toUpperCase() ?? 'ADMIN') as Role }];

  for (const target of targets) {
    if (!ALL_ROLES.includes(target.role)) {
      throw new Error(`Unknown role "${target.role}". Use one of: ${ALL_ROLES.join(', ')}`);
    }
  }

  const planted = await Promise.all(targets.map((target) => plant(target.email, target.role)));

  for (const p of planted) {
    console.log(`\n  ${p.role.padEnd(9)} ${p.email}  (valid until ${p.expiraEm.toISOString().slice(0, 10)})`);
    console.log(`  cookie    ${COOKIE_NAME}=${p.token}`);
  }

  const first = planted[0];
  if (first === undefined) return;
  console.log(`\n  curl:      curl -b '${COOKIE_NAME}=${first.token}' ${APP_URL}/jobs`);
  // O navegador (o do app do Claude, o Chrome): uma página do site aberta, esta linha no console,
  // e recarregar. O cookie sai sem HttpOnly — para o servidor tanto faz, ele só lê o valor.
  console.log(`  Browser:   at ${APP_URL}/signin, in the console: document.cookie = "${COOKIE_NAME}=${first.token}; path=/; SameSite=Lax${SECURE ? '; Secure' : ''}"\n`);
}

main()
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => void prisma.$disconnect());
