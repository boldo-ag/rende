/**
 * next.config.ts — a configuração do app. Copiada de outro app nosso, com as mesmas três decisões:
 *
 *  1. `output: 'standalone'` — a imagem Docker copia `.next/standalone` e roda `node server.js`.
 *     Sem isto a imagem precisa do `node_modules` inteiro e quadruplica de tamanho.
 *  2. `reactStrictMode` — o duplo render do dev denuncia efeito com estado compartilhado ANTES
 *     de ele virar bug em produção.
 *  3. `typedRoutes` — um `href` errado quebra o build em vez de virar 404 na frente de alguém.
 *
 * Sem `images.remotePatterns` de propósito (marco 4): o thumb e os frames do R2 são `<img>` com link
 * assinado e curto; o otimizador do Next guardaria uma cópia de um link que vence.
 *
 * `env.RENDE_VERSION` é o que `/api/health/ready` devolve. Vem do ambiente do build (o
 * Dockerfile pode passar o SHA do commit) e cai para a versão do `package.json` quando ninguém
 * passou nada — assim `npm run dev` também responde algo honesto.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { NextConfig } from 'next';

/** Versão declarada no `package.json`, lida no build. Nunca deixa o processo cair. */
function packageVersion(): string {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'));
    if (typeof parsed === 'object' && parsed !== null) {
      const { version } = parsed as { version?: unknown };
      if (typeof version === 'string' && version.length > 0) return version;
    }
  } catch {
    // package.json ilegível no contexto do build: o fallback abaixo é a resposta.
  }
  return '0.0.0-unknown';
}

const nextConfig: NextConfig = {
  output: 'standalone',
  reactStrictMode: true,
  typedRoutes: true,
  // O header `X-Powered-By: Next.js` só informa o atacante qual CVE tentar.
  poweredByHeader: false,
  env: {
    RENDE_VERSION: process.env.RENDE_VERSION ?? packageVersion(),
  },
};

export default nextConfig;
