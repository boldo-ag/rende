/**
 * Configuração do Prisma 7 (copiada de outro app nosso).
 *
 * Por que este arquivo existe: no Prisma 7 o bloco `datasource` do schema não aceita mais
 * `url`. A CLI procura a connection string AQUI. Sem este arquivo, `prisma migrate` sobe sem
 * saber em qual banco mexer.
 *
 * O `.env` é carregado à mão porque a CLI do Prisma 7 parou de fazer isso sozinha — mas SÓ
 * QUANDO FALTA. No container o `DATABASE_URL` vem do compose, o `.env` não existe, e a imagem
 * (o `standalone` do Next) nem traz o `dotenv`: um `import 'dotenv/config'` no topo derrubou o
 * primeiro deploy do stage de outro app nosso (02/09), com o `migrate deploy` do entrypoint falhando.
 */
import { createRequire } from 'node:module';

import { defineConfig } from 'prisma/config';

if (process.env['DATABASE_URL'] === undefined) {
  // `createRequire` e não `import`: o carregamento tem que ser CONDICIONAL, e um
  // `import` estático acontece antes de qualquer `if`.
  createRequire(`${process.cwd()}/`)('dotenv/config');
}

export default defineConfig({
  schema: 'prisma/schema.prisma',

  migrations: {
    path: 'prisma/migrations',
  },

  // A URL vive só no ambiente. Nunca escreva uma connection string neste arquivo:
  // ele é versionado, o `.env` não é.
  datasource: {
    url: process.env.DATABASE_URL,
  },
});
