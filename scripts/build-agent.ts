/**
 * Compila o agente (`agent/main.ts`) num executável só, com o Bun, para os três sistemas:
 *
 *   npm run agent:build              → dist/agent/rende-agent-macos-arm64
 *                                      dist/agent/rende-agent-windows-x64.exe
 *                                      dist/agent/rende-agent-linux-x64
 *   npm run agent:build -- macos     → só um (macos, windows ou linux)
 *
 * Precisa do Bun. Para o sistema que não é o desta máquina, o Bun baixa o runtime dele na primeira
 * vez (do registro do npm) e guarda em cache. O `c4d/probe.py` vai embutido no executável.
 *
 * Antes, escreve ao lado deles o `THIRD-PARTY-NOTICES.txt` (as licenças do Bun e das bibliotecas), que vai DENTRO de cada
 * executável também: `rende-agent --licenses` o imprime. Sem o texto de uma licença, nada é compilado.
 *
 * O executável NÃO lê `.env` nem `bunfig.toml` da pasta onde roda (`--no-compile-autoload-*`): a
 * configuração do agente é a dele (`agent/config.ts`), e um `.env` esquecido na pasta de uma torre
 * não pode mudar o que ela faz.
 *
 * Roda pelo Bun (`bun scripts/build-agent.ts`), mas só usa Node: o typecheck do repositório o lê.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TARGETS = [
  { name: 'macos', target: 'bun-darwin-arm64', file: 'rende-agent-macos-arm64' },
  { name: 'windows', target: 'bun-windows-x64', file: 'rende-agent-windows-x64.exe' },
  { name: 'linux', target: 'bun-linux-x64', file: 'rende-agent-linux-x64' },
] as const;

const wanted = process.argv.slice(2);
const unknown = wanted.filter((name) => !TARGETS.some((target) => target.name === name));
if (unknown.length > 0) throw new Error(`Unknown target: ${unknown.join(', ')}. Use macos, windows or linux.`);

const out = join(process.cwd(), 'dist', 'agent');
mkdirSync(out, { recursive: true });

/**
 * O Bun 1.4 deixa uma cópia do runtime (`.<hash>-00000000.bun-build`, ~58 MB) na pasta onde roda,
 * ao compilar para o macOS. As que ESTE build criou são apagadas no fim.
 */
const leftovers = (): Set<string> => new Set(readdirSync(process.cwd()).filter((name) => name.endsWith('.bun-build')));
const before = leftovers();

/** O que o agente leva dentro quem diz é o próprio Bun, numa compilação só para isso (o `--metafile`). */
const notices = join(out, 'THIRD-PARTY-NOTICES.txt');
const work = mkdtempSync(join(tmpdir(), 'rende-notices-'));
writeFileSync(notices, '');
execFileSync('bun', ['build', 'agent/main.ts', '--target=bun', `--outdir=${work}`, `--metafile=${join(work, 'meta.json')}`], { stdio: ['ignore', 'ignore', 'inherit'] });
const bun = execFileSync('bun', ['--version'], { encoding: 'utf8' }).trim();
execFileSync('bun', ['scripts/third-party-notices.ts', '--title', 'the render agent (rende-agent)', '--out', notices, '--metafile', join(work, 'meta.json'), '--bun', bun], { stdio: 'inherit' });
rmSync(work, { recursive: true, force: true });

for (const target of TARGETS) {
  if (wanted.length > 0 && !wanted.includes(target.name)) continue;
  const file = join(out, target.file);
  console.log(`\n  Building ${target.file} (${target.target})`);
  execFileSync(
    'bun',
    ['build', 'agent/main.ts', '--compile', `--target=${target.target}`, `--outfile=${file}`, '--no-compile-autoload-dotenv', '--no-compile-autoload-bunfig'],
    { stdio: 'inherit' },
  );
  const megabytes = statSync(file).size / (1024 * 1024);
  console.log(`  ${file}  ${megabytes.toFixed(1)} MB`);
}
for (const name of leftovers()) {
  if (!before.has(name)) rmSync(join(process.cwd(), name), { force: true });
}
console.log('');
