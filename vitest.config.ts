import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vitest/config';

/**
 * O Bun embute `import x from '…/receita.yaml' with { type: 'text' }` como texto no agente; o Vite não sabe
 * fazer isso, e este plugin faz o mesmo nos testes (20/12/2026, as receitas de renderizador).
 */
const yamlAsText: Plugin = {
  name: 'rende-yaml-as-text',
  load(id) {
    return id.endsWith('.yaml') || id.endsWith('.py') ? `export default ${JSON.stringify(readFileSync(id, 'utf8'))};` : null;
  },
};

// As regras do Rende são puras: rodam em Node, sem DOM, sem servidor, sem banco. Os testes de
// banco (`tests/db/`) ficam de fora daqui: eles rodam no `npm run test:db` (vitest.db.config.ts),
// contra um Postgres local.
export default defineConfig({
  plugins: [yamlAsText],
  test: {
    environment: 'node',
    // O ambiente da empresa (etapa 8a): com a locação, o Drive e o fuso. `tests/farm.test.ts` prova o Rende sem eles.
    env: { RENDE_COMPANY: 'Acme', RENDE_RENTALS: 'on', RENDE_TIMEZONE: 'America/Sao_Paulo', DRIVE_ROOT_FOLDER_ID: 'pasta-de-teste' },
    include: ['tests/**/*.test.ts'],
    exclude: ['tests/db/**', 'node_modules/**'],
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
});
