/**
 * O tema, em um lugar só (copiado de outro app nosso, sem a parte do app da casa).
 *
 * TRÊS ESTADOS, NÃO DOIS
 * `light`, `dark` e `system` são escolhas da pessoa. A diferença importa: alguém que escolheu
 * claro às 10h continua no claro quando o macOS vira escuro às 18h — quem escolheu `system`,
 * não. Quem nunca escolheu vê o escuro (`DEFAULT_THEME`, o padrão do design system de outro app nosso).
 *
 * COMO O ESTADO CHEGA NA TELA
 * O `<html>` ganha `data-theme` SEMPRE resolvido (`light` ou `dark`). A paleta escura do HeroUI
 * só responde a `[data-theme="dark"]` — sem o atributo, metade da tela ficaria escura (a nossa)
 * e metade clara (a dele). O script de boot resolve antes do primeiro paint, e não há flash.
 *
 * POR QUE TODO ACESSO AO localStorage ESTÁ EM try/catch
 * `localStorage` LANÇA — não devolve `null` — em janela anônima com site data bloqueado e dentro
 * de um iframe sem permissão de storage. Um `getItem` sem catch derruba o script de boot inteiro.
 *
 * DENTRO DO APP DA CASA (23/10/2026) o tema é o do app da casa, que segue o sistema: o seletor some
 * (globals.css) e a escolha guardada não vale (`readStoredTheme` e o script de boot leem o
 * `data-client="lite"` que o servidor escreveu no `<html>`). A escolha continua no storage, intacta, para
 * o dia em que a mesma origem abrir num navegador comum.
 *
 * Domínio puro: não importa React nem Next. As funções que tocam `document` só fazem sentido no
 * navegador — o script de boot abaixo é a única coisa daqui que roda antes da hidratação.
 */

import { insideLite, LITE_CLIENT_ID } from '@/lib/client/desktop-bridge';

/** A chave no `localStorage`. Namespace `rende.`: a origem é só do Rende, mas o hábito é bom. */
export const THEME_STORAGE_KEY = 'rende.theme';

/** O que a pessoa escolhe. */
export type ThemeChoice = 'light' | 'dark' | 'system';

/** Quem nunca escolheu vê o escuro. O claro existe e funciona. */
export const DEFAULT_THEME: ThemeChoice = 'dark';

/** O que a tela acaba mostrando, depois de resolver `system`. */
export type ResolvedTheme = 'light' | 'dark';

/** A ordem em que um seletor de tema deve listar as opções. */
export const THEME_CHOICES: readonly ThemeChoice[] = ['light', 'dark', 'system'];

/** Media query que responde pelo `system`. Uma string só, usada em dois lugares. */
export const PREFERS_DARK_QUERY = '(prefers-color-scheme: dark)';

export function isThemeChoice(value: unknown): value is ThemeChoice {
  return value === 'light' || value === 'dark' || value === 'system';
}

/** Lê a escolha persistida. Qualquer falha devolve o padrão. Nunca lança. */
export function readStoredTheme(): ThemeChoice {
  if (insideLite()) return 'system';
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isThemeChoice(stored) ? stored : DEFAULT_THEME;
  } catch {
    return DEFAULT_THEME;
  }
}

/**
 * Persiste a escolha (`system` também: uma origem sem a chave quer dizer "nunca escolheu" —
 * escuro —, não "escolheu seguir o sistema"). Devolve `false` quando o storage recusou a
 * escrita: o tema vale para esta aba, só não sobrevive ao reload.
 */
export function storeTheme(choice: ThemeChoice): boolean {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, choice);
    return true;
  } catch {
    return false;
  }
}

/** Escreve o `data-theme` no `<html>`, SEMPRE resolvido (ver o cabeçalho). */
export function applyTheme(choice: ThemeChoice): void {
  document.documentElement.setAttribute('data-theme', resolveTheme(choice));
}

/**
 * Mantém o `system` seguindo o sistema operacional enquanto a aba está aberta. Devolve a função
 * que desliga o ouvinte.
 */
export function watchSystemTheme(): () => void {
  try {
    const mq = window.matchMedia(PREFERS_DARK_QUERY);
    const virou = (): void => {
      if (readStoredTheme() === 'system') applyTheme('system');
    };
    mq.addEventListener('change', virou);
    return () => mq.removeEventListener('change', virou);
  } catch {
    return () => {};
  }
}

/** O que o sistema operacional está pedindo agora. `light` se não dá para saber. */
export function systemTheme(): ResolvedTheme {
  try {
    return window.matchMedia(PREFERS_DARK_QUERY).matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

/** A escolha resolvida no que a tela mostra de fato. */
export function resolveTheme(choice: ThemeChoice): ResolvedTheme {
  return choice === 'system' ? systemTheme() : choice;
}

/** Aplica E persiste, nessa ordem: se o storage recusar, a pessoa ainda vê o tema que pediu. */
export function setTheme(choice: ThemeChoice): boolean {
  applyTheme(choice);
  return storeTheme(choice);
}

/**
 * O script que roda ANTES do primeiro paint, como texto. Mora aqui, e não no componente, para a
 * chave e a semântica de `system` existirem em um lugar só. Escrito à mão, minúsculo e sem
 * dependência: ele é inline no HTML e bloqueia o parse até terminar.
 */
export const THEME_BOOTSTRAP_SCRIPT: string = [
  '(function(){',
  'var r=document.documentElement;',
  // Dentro do app da casa, a escolha guardada não vale: o tema é o do sistema, como o do app da casa.
  `if(r.getAttribute("data-client")!==${JSON.stringify(LITE_CLIENT_ID)}){`,
  'var t=null;try{',
  `t=window.localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)});`,
  '}catch(_){}',
  'if(t==="light"||t==="dark"){r.setAttribute("data-theme",t);return}',
  // Nunca escolheu (ou o storage recusou): o escuro, `DEFAULT_THEME`.
  `if(t!=="system"){r.setAttribute("data-theme",${JSON.stringify(DEFAULT_THEME)});return}`,
  '}',
  // `system` (ou dentro do app da casa): resolve a media query AQUI, síncrono, antes do primeiro paint.
  'var d=false;try{d=window.matchMedia("(prefers-color-scheme: dark)").matches}catch(_){}',
  'r.setAttribute("data-theme",d?"dark":"light")',
  '})();',
].join('');
