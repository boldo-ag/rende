#!/usr/bin/env node
/**
 * check-design-tokens.mjs — a trava: NENHUMA COR ESCRITA À MÃO (copiada de outro app nosso, que a
 * copiou do Planner).
 *
 * POR QUE ELA EXISTE
 * `docs/design/tokens.css` nasce em três camadas (primitivo → semântico → componente)
 * com consumo unidirecional, e o que isso compra é: trocar a paleta inteira um dia é
 * editar um arquivo. Basta um `#F8961E` solto num componente para essa promessa deixar de
 * valer, e ninguém descobre até a troca acontecer e uma tela ficar com a cor velha. Cor
 * escrita à mão também não tem par claro/escuro, e o par é o que faz o tema escuro existir
 * sem uma segunda folha de estilo.
 *
 * O mesmo vale para `font-family`: as famílias moram nos tokens (`--font-*`), e a troca de
 * uma delas só funciona se NENHUM outro seletor do projeto mencionar nome de família.
 *
 * O QUE ELA CHECA em `.tsx` e `.css` (o arquivo `tokens.css` é o único isento):
 *   1. literal de cor: `#hex`, `rgb()`, `rgba()`, `hsl()`, `hsla()`, `oklch()`, `lab()`, `lch()`, `hwb()`
 *   2. `font-family` / `fontFamily` com nome de família em vez de `var(--font-*)`
 *   3. classe de cor da paleta padrão do Tailwind (`bg-slate-100`, `text-red-500`):
 *      é cor escrita à mão com outra sintaxe, e não existe no design system da empresa
 *   4. emoji, glifo no lugar de ícone e raio de canto escrito à mão
 *
 * ESCAPE, COM PREÇO
 * Um arquivo pode se isentar com um comentário no topo, e o motivo é obrigatório:
 *     rende-tokens-allow: <motivo com pelo menos 10 caracteres>
 *
 * Roda em `npm run lint`. Sem dependência: só Node.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

const SCAN_DIRS = ['src'];
const SKIP_DIRS = new Set(['node_modules', '.next', 'dist', 'out', 'build', 'coverage', 'generated']);
const TARGET_EXT = /\.(tsx|css)$/;

/**
 * O único arquivo isento, por nome de base — a camada de tokens em si.
 * Isentar por nome e não por caminho é deliberado: a camada pode viver em
 * `docs/design/tokens.css` hoje e em `src/app/tokens.css` amanhã, e continua sendo
 * um arquivo só. Um SEGUNDO arquivo de tokens é o começo de duas paletas.
 */
const TOKEN_FILES = new Set(['tokens.css']);

// ─────────────────────────────── Detectores ───────────────────────────────

const TAILWIND_PALETTE =
  'slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose';
const TAILWIND_PREFIX =
  'bg|text|border|ring|fill|stroke|from|via|to|shadow|outline|decoration|accent|caret|divide|placeholder';

const DETECTORS = [
  {
    id: 'hex-color',
    // #rgb, #rgba, #rrggbb, #rrggbbaa — e nada que continue em letra/número depois.
    re: /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})(?![0-9a-zA-Z_-])/g,
    fix: 'Use var(--token) de docs/design/tokens.css. Se a cor ainda não tem token, ela nasce lá — ' +
      'com o par claro/escuro e o ink resolvido por luminância, nunca escolhido no call site.',
  },
  {
    id: 'color-function',
    re: /\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb|color-mix)\s*\(/g,
    fix: 'Use var(--token). Precisa de opacidade sobre um token? O token com alfa também nasce em ' +
      'tokens.css (é assim que --accent-soft existe), não no componente.',
  },
  {
    id: 'font-family',
    // font-family: X / fontFamily: 'X' — só passa se o valor for var(--…).
    re: /\b(?:font-family|fontFamily)\s*:\s*(?!var\(|inherit|initial|unset|revert)["'a-zA-Z]/g,
    fix: 'Use var(--font-ui), var(--font-display), var(--font-mono) ou var(--font-doc). Trocar uma ' +
      'família é trocar o token; isso não funciona se um seletor citar a família pelo nome.',
  },
  {
    id: 'emoji',
    // Emoji e pictográficos. Não existe uso legítimo: nem em texto, nem em rótulo.
    re: /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/gu,
    fix: 'Use <Icon name="…" /> de @/components/ui. Emoji é fonte do SISTEMA OPERACIONAL: o mesmo ' +
      'caractere é um desenho no Mac e outro no Windows, não herda a cor do texto (logo ignora o ' +
      'tema escuro e todo token), e vários têm apresentação dupla que o navegador escolhe sozinho. ' +
      'Se o significado ainda não tem nome, ele nasce no mapa de src/components/ui/icon.tsx.',
  },
  {
    id: 'glyph-as-icon',
    // Um geométrico ou uma seta que é o conteúdo INTEIRO de um elemento — `>✕<`, `>▾<`.
    // Aí ele não é texto, é um ícone desenhado com caractere. A mesma seta DENTRO de uma
    // frase (`Sep 1 → Sep 3`) ou nomeando uma tecla (`title="Próximo (↓)"`) passa: ali
    // ela é tipografia e nome de tecla, que é exatamente o que ela é.
    re: />\s*[\u{2190}-\u{21FF}\u{25A0}-\u{25FF}\u{2300}-\u{23FF}\u{2B58}]\s*</gu,
    fix: 'Use <Icon name="…" /> de @/components/ui. Um caractere sozinho dentro de um elemento é ' +
      'um ícone, e ícone desenhado com fonte não escala com o texto nem responde ao tema.',
  },
  {
    id: 'hand-written-radius',
    // rounded-[9px] / borderRadius: 8 / border-radius: 4px — só passa var(--…) e 0.
    // A aspa é opcional porque o valor pode vir como string num `style={{}}`.
    re: /\brounded-\[(?!var\()[^\]]+\]|\b(?:border-radius|borderRadius)\s*:\s*['"]?(?!var\(|0|inherit|initial|unset|revert)[\d.a-zA-Z]/g,
    fix: 'Use var(--radius-…) de docs/design/tokens.css (ou a utilitária `rounded-rN` / `rounded-surface`). ' +
      'Um raio cravado à mão é como a forma de um elemento sai do sistema sem ninguém ver: o valor ' +
      'lê igual na tela e não responde a nenhuma decisão. `0` passa, porque ponta reta é ausência ' +
      'de raio.',
  },
  {
    id: 'tailwind-palette',
    re: new RegExp(`\\b(?:${TAILWIND_PREFIX})-(?:${TAILWIND_PALETTE})-\\d{2,3}\\b`, 'g'),
    fix: 'A paleta padrão do Tailwind não é a paleta da empresa — usá-la põe na tela uma cor que nada ' +
      'mais no sistema consegue responder. Use a utilitária ligada ao token, ou style com var(--token).',
  },
];

// ─────────────────────────── Limpeza antes de casar ───────────────────────────

/**
 * Remove comentários para não acusar exemplo em documentação.
 * `//` só conta como comentário quando não vem depois de `:` (senão come `https://`).
 */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/[^\n]*/g, (_, p) => p);
}

/** Pragma de isenção do arquivo inteiro, com motivo obrigatório. */
function isExempt(source) {
  const m = /rende-tokens-allow:\s*(\S[^\n*]*)/.exec(source);
  return m !== null && m[1].trim().length >= 10;
}

function lineOf(source, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) if (source[i] === '\n') line += 1;
  return line;
}

// ─────────────────────────────── Varredura ───────────────────────────────

function walk(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return out; // pasta ainda não existe
  }
  for (const entry of entries) {
    if (entry.startsWith('.') || SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (TARGET_EXT.test(entry)) out.push(full);
  }
  return out;
}

function main() {
  const files = SCAN_DIRS.flatMap((d) => walk(join(ROOT, d)));
  const violations = [];

  for (const absolute of files) {
    const file = relative(ROOT, absolute);
    if (TOKEN_FILES.has(basename(absolute))) continue;

    const raw = readFileSync(absolute, 'utf8');
    if (isExempt(raw)) continue;

    const source = stripComments(raw);
    for (const detector of DETECTORS) {
      detector.re.lastIndex = 0;
      let match;
      while ((match = detector.re.exec(source)) !== null) {
        violations.push({
          file,
          line: lineOf(source, match.index),
          rule: detector.id,
          found: match[0].trim(),
          fix: detector.fix,
        });
      }
    }
  }

  if (violations.length === 0) {
    console.log(`check-design-tokens: ok — ${files.length} arquivo(s), 0 cor escrita à mão.`);
    return 0;
  }

  console.error(`\ncheck-design-tokens: ${violations.length} valor(es) escrito(s) à mão.\n`);
  for (const v of violations) {
    console.error(`  ${v.file}:${v.line}  [${v.rule}]`);
    console.error(`    encontrado: ${v.found}`);
    console.error(`    → ${v.fix}\n`);
  }
  console.error(
    'Por que isto existe: trocar a paleta inteira um dia tem que ser editar\n' +
      'docs/design/tokens.css, e nada mais (o design system veio de outro app nosso; notas internas).\n' +
      'Exceção legítima: um comentário no topo do arquivo com\n' +
      '  rende-tokens-allow: <motivo com pelo menos 10 caracteres>\n',
  );
  return 1;
}

process.exit(main());
