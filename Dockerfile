# syntax=docker/dockerfile:1.9
#
# A imagem do Rende (o desenho de outro app nosso). Um Dockerfile, três alvos úteis:
#
#   --target runner    (padrão) o painel e a API: Next 16 standalone. É o que o serviço `app` sobe.
#   --target worker    o processo de fundo (`worker/index.ts`): devolve para a fila a tarefa de
#                      máquina que sumiu, faz o backup do banco para o R2 (com o `pg_dump` 17) e
#                      entrega no Google Drive o zip de cada job que termina (0.9.0).
#                      O mesmo código do app, rodando pelo `tsx`.
#   --target migrator  só existe para ser copiado; não sobe sozinho.
#   --target agent-files  só os executáveis do agente, para tirar da montagem com `--output` (é de lá que
#                      a release do GitHub os pega: os mesmos bytes que vão dentro do painel).
#
# A ordem dos estágios importa: `runner` é o ÚLTIMO de propósito, para que um `docker build .`
# sem `--target` produza a imagem do app.
#
# Requer BuildKit (Docker 23+). Usa heredoc e cache mount.

ARG NODE_VERSION=24.20
ARG PRISMA_VERSION=7.8.0
ARG BUN_VERSION=1.4.2

# ─────────────────────────────────────────────────────────────────────────────
# base — Node 24.20 Alpine, o mesmo runtime do .nvmrc
# ─────────────────────────────────────────────────────────────────────────────
FROM node:${NODE_VERSION}-alpine AS base
# openssl + libc6-compat: o Prisma não sobe no musl puro sem eles. `tini` dá reaping de zumbi e
# propagação de SIGTERM (o Next standalone roda como PID 1 sem isso e ignora o stop do compose).
RUN apk add --no-cache libc6-compat openssl tini
WORKDIR /app
# Nada daqui liga para fora sozinho: nem a telemetria do Next, nem o aviso de "versão nova" do Prisma (que manda um
# número da máquina a cada `migrate deploy`).
ENV NEXT_TELEMETRY_DISABLED=1 \
    CHECKPOINT_DISABLE=1

# ─────────────────────────────────────────────────────────────────────────────
# deps — node_modules completo, resolvido só do lockfile
# ─────────────────────────────────────────────────────────────────────────────
FROM base AS deps
# .npmrc entra junto: o npm 11 bloqueia install script por padrão, e sem a lista de lá o Prisma
# e o esbuild não baixam o que precisam.
COPY package.json package-lock.json .npmrc ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci --no-audit --no-fund

# ─────────────────────────────────────────────────────────────────────────────
# builder — prisma generate + next build
# ─────────────────────────────────────────────────────────────────────────────
FROM base AS builder
ENV NODE_ENV=production
# O `next build` carrega o cliente Prisma, que estoura no construtor sem connection string. Esta
# URL é de mentira e existe só durante o build: o runtime recebe a DATABASE_URL de verdade pelo
# compose, e nada dela é gravado na imagem final (este estágio é descartado).
ENV DATABASE_URL="postgresql://build:build@127.0.0.1:5432/build?schema=public"

COPY --from=deps /app/node_modules ./node_modules
COPY . .

# Guarda-corpo: `src/app/globals.css` importa `docs/design/tokens.css` — o design system é entrada
# de build, não documentação. Se o `.dockerignore` um dia comer a pasta, o build tem que parar
# AQUI, e não sair uma imagem com a tela sem cor.
RUN test -f docs/design/tokens.css || { \
      echo "FATAL: docs/design/tokens.css nao esta no contexto do build (ver .dockerignore)."; \
      exit 1; \
    }

RUN npx prisma generate
RUN npm run build

# Guarda-corpo: sem `output: 'standalone'` no next.config o estágio runner copia um diretório
# vazio e a imagem sobe sem servidor.
RUN test -f .next/standalone/server.js || { \
      echo "FATAL: .next/standalone/server.js nao existe."; \
      echo "       next.config precisa de: output: 'standalone'"; \
      exit 1; \
    }

# O painel abre arquivo por um caminho que vem do ambiente (`AGENT_DIST_DIR`), e o rastreio do Next, sem saber
# qual, leva a pasta do projeto INTEIRA para o standalone: em 22/12/2026 a imagem de produção tinha 2,67 GB, com
# 17 agentes velhos dentro. O servidor compilado só usa estes quatro; o runner copia o resto do que precisa.
RUN find .next/standalone -mindepth 1 -maxdepth 1 \
      ! -name .next ! -name node_modules ! -name package.json ! -name server.js -exec rm -rf {} +

# ─────────────────────────────────────────────────────────────────────────────
# migrator — só o CLI do Prisma, para o `migrate deploy` do entrypoint
# ─────────────────────────────────────────────────────────────────────────────
# Instalado num package.json próprio em vez de arrastar os devDependencies inteiros do projeto
# para a imagem final: ~40 MB contra ~500 MB.
FROM base AS migrator
ARG PRISMA_VERSION
WORKDIR /opt/prisma-cli
COPY .npmrc ./
RUN --mount=type=cache,target=/root/.npm \
    npm init -y > /dev/null && \
    npm install --no-audit --no-fund --omit=optional "prisma@${PRISMA_VERSION}"

# ─────────────────────────────────────────────────────────────────────────────
# worker — o laço de fundo (marco 2: a tarefa de máquina que sumiu volta para a fila; marco 4: o
# backup do banco para o R2; 0.9.0: a entrega no Drive, só com `fetch` e `node:zlib` — nada novo na
# imagem. A conta do Drive NÃO entra aqui: é montada pelo compose, e `secrets/` está no .dockerignore).
# ─────────────────────────────────────────────────────────────────────────────
# Não é standalone: o worker importa `src/lib` direto (pelo `tsx`, que lê os `paths` do
# tsconfig) e precisa do cliente Prisma gerado no builder. A imagem é maior que a do app, e está
# tudo bem — ela não atende request de ninguém. O mesmo desenho do worker de outro app nosso.
# 0.8.0: a mesma imagem leva o CLI do token de máquina (`worker/cli/machine-token.ts`, copiado com
# `worker/`), rodado com `docker compose … exec -T worker npx tsx worker/cli/machine-token.ts …`: o
# `tsx` (de `node_modules`), `src/`, o `tsconfig.json` e o cliente Prisma gerado já estão aqui.
FROM base AS worker
# Sem o aviso de "npm novo": ele saía no meio da tela de quem instala e de quem roda um comando daqui.
ENV NODE_ENV=production \
    NPM_CONFIG_UPDATE_NOTIFIER=false
# O backup do banco (marco 4): `pg_dump -Fc` de hora em hora para o R2. O cliente é o 17, a mesma
# versão do servidor (um `pg_dump` mais velho que o servidor se recusa a rodar).
RUN apk add --no-cache postgresql17-client
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/package.json /app/tsconfig.json ./
COPY --from=builder --chown=node:node /app/src ./src
COPY --from=builder --chown=node:node /app/worker ./worker
COPY --from=builder --chown=node:node /app/prisma ./prisma
# As receitas que vêm com o Rende (21/12/2026): o worker as põe no banco ao subir.
COPY --from=builder --chown=node:node /app/recipes ./recipes
# As licenças do que vai na imagem (e a do Rende, quando existe): lidas daqui de dentro, por último.
RUN --mount=type=bind,from=builder,source=/app,target=/build \
    node --no-warnings /build/scripts/third-party-notices.ts --title "the Rende worker image" --out THIRD-PARTY-NOTICES.txt \
      --modules node_modules --modules /usr/local/lib/node_modules --package /opt/yarn-* \
      --node --alpine /lib/apk/db/installed && \
    sh /build/scripts/copy-licenses.sh /build .
USER node
ENTRYPOINT ["/sbin/tini", "--", "node", "--import", "tsx", "worker/index.ts"]

# ─────────────────────────────────────────────────────────────────────────────
# agents — os executáveis do agente (Linux, Windows e Mac), que vão DENTRO da imagem do painel
# ─────────────────────────────────────────────────────────────────────────────
# Etapa 9a: antes, o agente era compilado no Mac e copiado à mão para `agent-dist/`. Assim, o agente
# que o painel entrega é sempre o da versão dele. Só copia o que o agente lê: mudar uma tela não
# recompila o agente. Debian, e não Alpine: o Bun compila com o próprio runtime dele, que é glibc.
FROM oven/bun:${BUN_VERSION} AS agents
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
# O `*` é de propósito: o LICENSE só existe na cópia pública. Se ela perder o arquivo, o script dos avisos para tudo.
COPY package.json tsconfig.json LICENSE* ./
COPY scripts/build-agent.ts scripts/third-party-notices.ts ./scripts/
COPY licenses ./licenses
COPY src/lib ./src/lib
COPY recipes ./recipes
COPY blender ./blender
COPY c4d ./c4d
COPY agent ./agent
RUN bun scripts/build-agent.ts && cd dist/agent && sha256sum rende-agent-* THIRD-PARTY-NOTICES.txt > SHA256SUMS

FROM scratch AS agent-files
COPY --from=agents /app/dist/agent/ /

# ─────────────────────────────────────────────────────────────────────────────
# runner — o app. ÚLTIMO ESTÁGIO de propósito (alvo padrão do build).
# ─────────────────────────────────────────────────────────────────────────────
FROM base AS runner

ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    AGENT_DIST_DIR=/app/agent-dist

# `node` (uid 1000) já vem na imagem oficial. Nada roda como root.
WORKDIR /app

# O standalone traz o próprio server.js e só as dependências que o trace achou.
COPY --from=builder --chown=node:node /app/.next/standalone ./
COPY --from=builder --chown=node:node /app/.next/static ./.next/static
COPY --from=builder --chown=node:node /app/public ./public

# Os executáveis do agente, que `/api/agent/download/<sistema>` entrega com o token da máquina.
COPY --from=agents /app/dist/agent/ ./agent-dist/

# Schema, migrations e o prisma.config.ts: o entrypoint roda `prisma migrate deploy`.
COPY --from=builder --chown=node:node /app/prisma ./prisma
COPY --from=builder --chown=node:node /app/prisma.config.ts ./prisma.config.ts
COPY --from=migrator --chown=node:node /opt/prisma-cli /opt/prisma-cli

# O `prisma.config.ts` mora em `/app` e importa `prisma/config`, que o Node resolve a partir de
# `/app/node_modules` — o node_modules do STANDALONE, que só traz o que o trace do Next achou (e o
# trace não olha para um arquivo de config da CLI). Sem o symlink, o `migrate deploy` falha com
# `Cannot find module 'prisma/config'` e o container entra em laço de restart (o primeiro deploy do
# stage de outro app nosso, 02/09).
RUN mkdir -p /app/node_modules && \
    ln -sfn /opt/prisma-cli/node_modules/prisma /app/node_modules/prisma && \
    chown -h node:node /app/node_modules/prisma

# As licenças do que vai na imagem, que o painel mostra em `/third-party-notices.txt` (e a do Rende, quando existe). O
# standalone vem sem os arquivos de licença: os textos saem do `node_modules` inteiro, no estágio builder.
RUN --mount=type=bind,from=builder,source=/app,target=/build \
    node --no-warnings /build/scripts/third-party-notices.ts --title "the Rende panel image" --out THIRD-PARTY-NOTICES.txt \
      --modules node_modules --modules /opt/prisma-cli/node_modules --modules /usr/local/lib/node_modules --package /opt/yarn-* \
      --texts /build/node_modules --next /build --fonts public/fonts \
      --node --alpine /lib/apk/db/installed --append agent-dist/THIRD-PARTY-NOTICES.txt && \
    sh /build/scripts/copy-licenses.sh /build .

COPY <<'SH' /app/docker-entrypoint.sh
#!/bin/sh
# Entrypoint do app. Duas responsabilidades e nada mais:
#   1. aplicar as migrations pendentes (a menos que RUN_MIGRATIONS=0);
#   2. virar o servidor Next.
#
# Regra expand/contract: nenhuma migration deste projeto pode dropar, renomear ou tornar NOT NULL
# uma coluna existente num passo só. O `migrate deploy` do Prisma pega advisory lock próprio,
# então duas instâncias subindo juntas não se atropelam.
set -e

log() { printf '{"ts":"%s","level":"%s","svc":"app","msg":"%s"}\n' \
        "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "$2"; }

if [ "${RUN_MIGRATIONS:-1}" = "1" ]; then
  log info "applying database migrations"
  if ! /opt/prisma-cli/node_modules/.bin/prisma migrate deploy --schema /app/prisma/schema.prisma; then
    log error "prisma migrate deploy failed; refusing to start"
    exit 1
  fi
  log info "database migrations applied"
else
  log warn "RUN_MIGRATIONS=0, skipping migrations"
fi

log info "starting next server"
exec node server.js
SH

RUN chmod +x /app/docker-entrypoint.sh && chown node:node /app/docker-entrypoint.sh

USER node
EXPOSE 3000

# O healthcheck de verdade está no compose (`/api/health/live`). Este aqui existe para quem roda
# a imagem solta, sem compose.
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/sbin/tini", "--", "/app/docker-entrypoint.sh"]
