// ESLint 9, flat config (copiado de outro app nosso).
//
// Este arquivo é METADE da trava de camada. A outra metade é `scripts/check-layering.mjs`,
// que pega o que o ESLint não pega (uso de `prisma.`, orçamento de linhas fora de JSX).
// Os dois rodam no `npm run lint`; nenhum é opcional.
//
// A fronteira que estas regras protegem: não há monorepo, e `src/lib` é a fronteira. O worker
// e o agente vão importar as regras de lá sem Next por perto. Ela sai de graça com lint — e
// some em silêncio sem ele.

import next from 'eslint-config-next';

/** Mensagem única para o erro mais comum: importar o framework dentro do domínio. */
const LIB_PURITY =
  'src/lib/** é domínio puro. O worker e o agente importam esta pasta sem Next por perto. ' +
  'Mova o que precisa do framework para o route handler ou para o componente, e deixe aqui só a regra.';

const NO_GLOBAL_PRISMA =
  'O cliente Prisma chega pelo Ctx (`ctx.db`), nunca por import — é isso que faz o comando rodar ' +
  'dentro e fora de uma transação e ser testável sem servidor.';

const NO_DB_IN_UI =
  'Camada de UI não fala com o banco. O route handler monta um Ctx e chama uma regra de ' +
  'src/lib; page.tsx e componente recebem dado já pronto.';

const EN_ONLY_DATES =
  'A UI é 100% em inglês e data é formatada em en-US. Não importe locale de date-fns.';

/** Os imports proibidos dentro de `src/lib/**`. */
const libRestrictedImports = (extraPaths = []) => [
  'error',
  {
    paths: [
      { name: 'react', message: LIB_PURITY },
      { name: 'react-dom', message: LIB_PURITY },
      { name: 'server-only', message: LIB_PURITY },
      { name: 'client-only', message: LIB_PURITY },
      ...extraPaths,
    ],
    patterns: [
      { group: ['next', 'next/*'], message: LIB_PURITY },
      { group: ['react/*', 'react-dom/*'], message: LIB_PURITY },
      {
        group: ['@/app', '@/app/*', '@/components', '@/components/*'],
        message: 'A dependência é de fora para dentro: a UI importa src/lib, nunca o contrário.',
      },
      { group: ['date-fns/locale/*'], message: EN_ONLY_DATES },
    ],
  },
];

export default [
  {
    ignores: [
      '.next/**',
      'out/**',
      'build/**',
      'dist/**',
      'coverage/**',
      'node_modules/**',
      'next-env.d.ts',
      'prisma/generated/**',
      'src/generated/**',
      // Os scripts Python que rodam dentro do C4D.
      'c4d/**',
      // Worktrees dos agentes: cópias do repo, com o próprio lint.
      '.claude/**',
    ],
  },

  ...next,

  {
    linterOptions: {
      // Comentário de disable que não desliga nada é mentira sobre o estado do código.
      reportUnusedDisableDirectives: 'warn',
    },
  },

  // ───────────────────────── Regras gerais de TypeScript ─────────────────────────
  {
    files: ['**/*.{ts,tsx,mts}'],
    rules: {
      // Sem `any` solto. O disable exige descrição, então todo `any` que sobreviver vem com
      // o motivo escrito ao lado.
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/ban-ts-comment': [
        'error',
        {
          'ts-ignore': true,
          'ts-nocheck': true,
          'ts-expect-error': 'allow-with-description',
          minimumDescriptionLength: 12,
        },
      ],
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      // `console.log` esquecido num componente vai para o console de quem usa o painel.
      // `warn`/`error` passam: são diagnóstico, e é onde o log de verdade mora por enquanto.
      'no-console': ['error', { allow: ['warn', 'error'] }],
      'no-restricted-imports': [
        'error',
        { patterns: [{ group: ['date-fns/locale/*'], message: EN_ONLY_DATES }] },
      ],
    },
  },

  // ───────────────────────── `src/lib/**` é domínio puro ─────────────────────────
  {
    files: ['src/lib/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': libRestrictedImports([
        { name: '@prisma/client', message: NO_GLOBAL_PRISMA },
        { name: '@/lib/db', message: NO_GLOBAL_PRISMA },
      ]),
    },
  },

  // O único lugar do repositório que pode construir o cliente Prisma.
  {
    files: ['src/lib/db/**/*.ts'],
    rules: {
      'no-restricted-imports': libRestrictedImports(),
    },
  },

  // ───────────────────────── A camada de UI ─────────────────────────
  {
    files: ['src/app/**/*.{ts,tsx}', 'src/components/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: '@prisma/client', message: NO_DB_IN_UI },
            { name: '@/lib/db', message: NO_DB_IN_UI },
          ],
          patterns: [
            { group: ['@/lib/db', '@/lib/db/*'], message: NO_DB_IN_UI },
            { group: ['date-fns/locale/*'], message: EN_ONLY_DATES },
          ],
        },
      ],
    },
  },

  // ───────────────────────── Scripts de build e travas ─────────────────────────
  {
    // `.ts` entra junto: `dev-session.ts` é uma ferramenta de linha de comando cuja função É
    // escrever no terminal. A regra existe para impedir `console.log` esquecido num
    // componente, não para calar um CLI.
    files: [
      'scripts/**/*.{mjs,js,ts}',
      'prisma/*.ts',
      '*.config.{mjs,js,ts}',
      'eslint.config.mjs',
    ],
    rules: {
      'no-console': 'off',
      'import/no-anonymous-default-export': 'off',
    },
  },
];
