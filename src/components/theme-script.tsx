/**
 * `<ThemeScript>` — o único script inline do app (copiado de outro app nosso).
 *
 * POR QUE ELE EXISTE
 * O tema explícito mora no `localStorage`, que só existe no navegador. O servidor não tem como
 * renderizar o `<html>` já com o `data-theme` certo. Sem este script: HTML chega no tema padrão →
 * React hidrata → um efeito lê o storage → a tela inteira troca de cor na frente da pessoa.
 *
 * POR QUE INLINE, E NÃO UM COMPONENTE CLIENTE
 * Um `useEffect` roda DEPOIS do primeiro paint — tarde demais, por definição. Um `<script src>`
 * externo é uma requisição de rede antes do primeiro paint. Inline e síncrono é a única forma que
 * executa entre o parse do HTML e a pintura.
 *
 * ONDE ELE ENTRA: como primeiro filho do `<body>` (ver `layout.tsx`): o parser executa o script
 * antes de continuar lendo o resto do body.
 *
 * CSP: quando houver um nonce por request, ele chega pela prop `nonce` e nada mais muda.
 */
import { THEME_BOOTSTRAP_SCRIPT } from '@/lib/theme';

export interface ThemeScriptProps {
  /** Nonce da CSP, quando existir. */
  readonly nonce?: string;
}

export function ThemeScript({ nonce }: ThemeScriptProps) {
  return <script nonce={nonce} dangerouslySetInnerHTML={{ __html: THEME_BOOTSTRAP_SCRIPT }} />;
}
