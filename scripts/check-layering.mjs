#!/usr/bin/env node
/**
 * check-layering.mjs — A TRAVA (copiada de outro app nosso, que a copiou do Planner).
 *
 * O PROBLEMA QUE ELA RESOLVE
 * O worker e o agente do Rende só ficam finos se nenhuma regra de negócio morar em
 * `route.ts`, `page.tsx` ou componente. Isso é disciplina, e disciplina sem trava dura três
 * semanas. Aqui a disciplina vira erro de build.
 *
 * O QUE ELA CHECA — heurísticas concretas, não "boas práticas":
 *   1. Camada de UI não importa `@prisma/client` nem `@/lib/db`.
 *   2. Camada de UI não usa `prisma.` nem SQL cru (`$queryRaw`, `$executeRaw`).
 *   3. `route.ts`, `page.tsx` e componente têm ORÇAMENTO DE LINHAS fora de JSX.
 *      É a única heurística aproximada aqui, e é de propósito: contar linhas de
 *      lógica não prova nada sozinho, mas um handler de 90 linhas é sempre um
 *      handler com regra dentro.
 *   4. `src/lib/**` não importa `next/*`, `react`, `server-only` ou a camada de UI.
 *   5. `@prisma/client` só é importado em `src/lib/db/**`.
 *
 * (A regra 6 de outro app nosso — a ponte do app desktop — saiu: o Rende não tem app desktop.)
 *
 * ESCAPE, COM PREÇO
 * Um arquivo pode dispensar UMA regra com um pragma no topo, e o pragma exige motivo:
 *     rende-layering-allow: ui-line-budget — tabela de 40 colunas gerada à mão
 *  (dentro de um comentário de bloco, no topo do arquivo)
 * Sem motivo, o pragma não vale. É para a exceção ficar visível no diff, não confortável.
 *
 * Roda em `npm run lint`. Sem dependência: só Node.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

// ─────────────────────────────── Orçamentos ───────────────────────────────

/**
 * "Casca de 15 linhas" é o que o plano descreve (§2.2 D5). 25 é a margem: parse,
 * ctx, chamada, catch, e ainda sobra. Passar disto é regra vazando para o handler.
 */
const ROUTE_LOGIC_BUDGET = 25;

/** Componente e page: hooks, derivações de view e handlers curtos cabem em 45. */
const COMPONENT_LOGIC_BUDGET = 45;

// ─────────────────────────────── Alvos ───────────────────────────────

const SCAN_DIRS = ['src'];
const SKIP_DIRS = new Set(['node_modules', '.next', 'dist', 'out', 'build', 'coverage', 'generated']);
const CODE_EXT = /\.(ts|tsx|mts)$/;

const is = {
  lib: (p) => p.startsWith(`src${sep}lib${sep}`),
  libDb: (p) => p.startsWith(`src${sep}lib${sep}db${sep}`) || p === join('src', 'lib', 'db.ts'),
  app: (p) => p.startsWith(`src${sep}app${sep}`),
  component: (p) => p.startsWith(`src${sep}components${sep}`) && p.endsWith('.tsx'),
  route: (p) => p.endsWith(`${sep}route.ts`),
  page: (p) =>
    /(^|[\\/])(page|layout|template|default|loading|error|not-found|global-error)\.tsx$/.test(p),
};

// ─────────────────────────────── Regras ───────────────────────────────

/**
 * Cada regra: id (usado no pragma), quais arquivos, e o que fazer.
 * `fix` é o texto que o desenvolvedor lê às 23h — ele diz O QUE FAZER, não o que é errado.
 */
const RULES = [
  {
    id: 'ui-no-prisma-import',
    applies: (p) => is.app(p) || is.component(p),
    scan: (lines, report) => {
      forEachImport(lines, (source, n) => {
        // `@/lib/db` e qualquer coisa debaixo dele (`@/lib/db/client`). A expressão de outro app nosso
        // (`(\/|$)$`) só pegava `@/lib/db` e `@/lib/db/`; quem segurava o resto era o ESLint.
        if (/^@prisma\/client$|^\.prisma\/client$|^@\/lib\/db(\/.*)?$/.test(source)) {
          report(
            n,
            `importa "${source}"`,
            'A UI não fala com o banco. No route handler: monte o Ctx (src/lib/request-ctx.ts) e chame ' +
              'uma regra de src/lib. Em page.tsx/componente: receba o dado já pronto por props ou loader.',
          );
        }
      });
    },
  },
  {
    id: 'ui-no-prisma-usage',
    applies: (p) => is.app(p) || is.component(p),
    scan: (lines, report) => {
      lines.forEach((line, i) => {
        if (isNoise(line)) return;
        const m = /\bprisma\s*\.\s*[A-Za-z_$]/.exec(line);
        if (m) {
          report(
            i + 1,
            `usa \`${m[0].trim()}…\``,
            'Query no route/componente é a regra de negócio nascendo no lugar errado. Mova para uma ' +
              'função de src/lib que recebe o Ctx, e chame-a daqui.',
          );
        }
        const raw = /\$(queryRaw|executeRaw|queryRawUnsafe|executeRawUnsafe)\b/.exec(line);
        if (raw) {
          report(
            i + 1,
            `usa \`${raw[0]}\``,
            'SQL cru na camada de UI. Ele mora em src/lib, atrás de uma função nomeada.',
          );
        }
      });
    },
  },
  {
    id: 'ui-line-budget',
    applies: (p) => is.route(p) || is.page(p) || is.component(p),
    scan: (lines, report, file) => {
      const budget = is.route(file) ? ROUTE_LOGIC_BUDGET : COMPONENT_LOGIC_BUDGET;
      const logic = countLogicLines(lines);
      if (logic.count <= budget) return;
      const sample = logic.samples.slice(0, 3).map(({ n, text }) => `      linha ${n}: ${text}`);
      report(
        logic.samples[0]?.n ?? 1,
        `${logic.count} linhas de lógica fora de JSX (o teto é ${budget})`,
        `Extraia a regra para src/lib e deixe aqui só a casca. Amostra do que foi contado:\n${sample.join('\n')}`,
      );
    },
  },
  {
    id: 'lib-no-framework',
    applies: (p) => is.lib(p),
    scan: (lines, report) => {
      forEachImport(lines, (source, n) => {
        const banned =
          /^next$|^next\//.test(source) ||
          /^react$|^react\//.test(source) ||
          /^react-dom$|^react-dom\//.test(source) ||
          source === 'server-only' ||
          source === 'client-only';
        if (banned) {
          report(
            n,
            `importa "${source}"`,
            'src/lib é domínio puro: o worker e o agente importam esta pasta sem Next por perto. ' +
              'O que precisa do framework fica no route handler ou no componente.',
          );
        }
        if (/^@\/(app|components)(\/|$)/.test(source)) {
          report(
            n,
            `importa "${source}"`,
            'A dependência é de fora para dentro. A UI importa src/lib; src/lib nunca importa a UI.',
          );
        }
      });
    },
  },
  {
    id: 'prisma-client-boundary',
    applies: (p) => !is.libDb(p) && p.startsWith(`src${sep}`),
    scan: (lines, report) => {
      forEachImport(lines, (source, n) => {
        if (/^@prisma\/client$|^\.prisma\/client$/.test(source)) {
          report(
            n,
            `importa "${source}"`,
            'O cliente Prisma é construído em src/lib/db/ e chega a todo lugar pelo Ctx (`ctx.db`). ' +
              'Precisa só dos TIPOS? Importe-os de src/lib/db/types.',
          );
        }
      });
    },
  },
];

// ─────────────────────────── Análise de texto ───────────────────────────

/** Linha que não conta: vazia, comentário de linha, ou dentro de bloco de comentário. */
function isNoise(line) {
  const t = line.trim();
  return t === '' || t.startsWith('//') || t.startsWith('*') || t.startsWith('/*');
}

/** Percorre os `import ... from 'x'`, `export ... from 'x'` e `import('x')`. */
function forEachImport(lines, visit) {
  lines.forEach((line, i) => {
    if (isNoise(line)) return;
    const patterns = [
      /^\s*import\s[^;]*?from\s*['"]([^'"]+)['"]/,
      /^\s*import\s*['"]([^'"]+)['"]/,
      /^\s*export\s[^;]*?from\s*['"]([^'"]+)['"]/,
      /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/,
      /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/,
    ];
    for (const re of patterns) {
      const m = re.exec(line);
      if (m) {
        visit(m[1], i + 1);
        return;
      }
    }
  });
}

/** Some com strings e comentários para o contador não se confundir com parênteses. */
function neutralize(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
    .replace(/`(?:\\.|[^`\\])*`/g, '``')
    .replace(/'(?:\\.|[^'\\])*'/g, "''")
    .replace(/"(?:\\.|[^"\\])*"/g, '""');
}

function parenBalance(line) {
  let n = 0;
  for (const ch of line) {
    if (ch === '(') n += 1;
    else if (ch === ')') n -= 1;
  }
  return n;
}

/**
 * Conta as linhas que NÃO são import, tipo, diretiva, ou JSX.
 *
 * É heurística, e assumidamente: o objetivo é acender um alarme quando um arquivo
 * de casca engorda, não julgar cada linha. Por isso a mensagem de erro mostra uma
 * amostra do que foi contado — quem lê decide se o alarme é justo.
 */
function countLogicLines(rawLines) {
  const lines = neutralize(rawLines.join('\n')).split('\n');
  let count = 0;
  const samples = [];

  let inJsx = false;
  let jsxDepth = 0;
  let inTypeBlock = false;
  let typeDepth = 0;

  lines.forEach((line, i) => {
    const t = line.trim();
    if (t === '') return;

    if (inJsx) {
      jsxDepth += parenBalance(t);
      if (jsxDepth <= 0) inJsx = false;
      return;
    }
    if (inTypeBlock) {
      typeDepth += braceBalance(t);
      if (typeDepth <= 0) inTypeBlock = false;
      return;
    }

    // Declaração de tipo/interface: contrato, não lógica.
    if (/^(export\s+)?(type|interface)\s+\w/.test(t)) {
      typeDepth = braceBalance(t);
      if (typeDepth > 0) inTypeBlock = true;
      return;
    }
    if (/^(import|export)\b/.test(t) && /['"]/.test(t)) return;
    if (/^['"]use (client|server)['"]\s*;?$/.test(t)) return;

    // Início de um return de JSX.
    if (/\breturn\s*\(\s*$/.test(t) || /\breturn\s*\(\s*</.test(t)) {
      jsxDepth = parenBalance(t);
      if (jsxDepth > 0) inJsx = true;
      return;
    }
    if (/\breturn\s*</.test(t)) return;

    // Linhas que são só estrutura/JSX solto.
    if (/^<\/?[A-Za-z>]/.test(t)) return;
    if (/^\{?\s*\/?>[;,)}\]]*$/.test(t)) return;
    if (/^[)}\]>,;]+$/.test(t)) return;
    if (/^\{\s*\/?\*/.test(t)) return;

    count += 1;
    if (samples.length < 3) samples.push({ n: i + 1, text: t.slice(0, 90) });
  });

  return { count, samples };
}

function braceBalance(line) {
  let n = 0;
  for (const ch of line) {
    if (ch === '{') n += 1;
    else if (ch === '}') n -= 1;
  }
  return n;
}

/** Pragma `rende-layering-allow: <regra> — <motivo>`; o motivo é obrigatorio. */
function allowedRules(source) {
  const allowed = new Set();
  const re = /rende-layering-allow:\s*([a-z-]+)\s*(?:—|--|-)\s*(\S[^\n*]*)/g;
  let m;
  while ((m = re.exec(source)) !== null) {
    if (m[2].trim().length >= 10) allowed.add(m[1]);
  }
  return allowed;
}

// ─────────────────────────────── Varredura ───────────────────────────────

function walk(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return out; // pasta ainda não existe: a Fase 0 está sendo escrita agora
  }
  for (const entry of entries) {
    if (entry.startsWith('.') || SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (CODE_EXT.test(entry)) out.push(full);
  }
  return out;
}

function main() {
  const files = SCAN_DIRS.flatMap((d) => walk(join(ROOT, d)));
  const violations = [];

  for (const absolute of files) {
    const file = relative(ROOT, absolute);
    const source = readFileSync(absolute, 'utf8');
    const lines = source.split('\n');
    const allowed = allowedRules(source);

    for (const rule of RULES) {
      if (!rule.applies(file)) continue;
      if (allowed.has(rule.id)) continue;
      rule.scan(
        lines,
        (line, what, fix) => violations.push({ file, line, rule: rule.id, what, fix }),
        file,
      );
    }
  }

  if (violations.length === 0) {
    console.log(`check-layering: ok — ${files.length} arquivo(s), 0 violação.`);
    return 0;
  }

  console.error(`\ncheck-layering: ${violations.length} violação(ões) da fronteira de camada.\n`);
  for (const v of violations) {
    console.error(`  ${v.file}:${v.line}  [${v.rule}]`);
    console.error(`    ${v.what}`);
    console.error(`    → ${v.fix}\n`);
  }
  console.error(
    'Por que isto existe: o worker e o agente do Rende só ficam finos se a regra morar em src/lib\n' +
      '(notas internas, 12/10/2026).\n' +
      'Exceção legítima: um comentário no topo do arquivo com\n' +
      '  rende-layering-allow: <regra> — <motivo com pelo menos 10 caracteres>\n',
  );
  return 1;
}

process.exit(main());
