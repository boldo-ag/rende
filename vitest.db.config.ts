import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/**
 * Os testes DE BANCO (`npm run test:db`): a fila de verdade, num banco `rende_test` do Postgres
 * local, que o próprio setup cria e migra (`tests/db/global-setup.ts`). Só em localhost.
 *
 * Um arquivo de cada vez (`fileParallelism: false`): os arquivos dividem o mesmo banco, e cada
 * teste começa limpando as tabelas. Dentro de um teste, a concorrência é de propósito (duas
 * máquinas pedindo tarefa ao mesmo tempo).
 */
export default defineConfig({
  test: {
    environment: 'node',
    // O ambiente da empresa (etapa 8a): com a locação, o Drive e o fuso. `tests/farm.test.ts` prova o Rende sem eles.
    env: { RENDE_COMPANY: 'Acme', RENDE_RENTALS: 'on', RENDE_UPSCALE: 'on', RENDE_TIMEZONE: 'America/Sao_Paulo', DRIVE_ROOT_FOLDER_ID: 'pasta-de-teste' },
    include: ['tests/db/**/*.test.ts'],
    globalSetup: ['tests/db/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
});
