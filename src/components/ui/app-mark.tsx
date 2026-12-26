/**
 * A MARCA DO RENDE — o ícone do app: o "Re" branco sobre a estampa (16/10/2026, no lugar da palavra
 * "Rende", pedido do time). Copiado do `app-mark.tsx` de outro app nosso. Mora no topo (leva aos jobs) e no
 * cartão de entrada (login, acesso negado).
 *
 * O CANTO JÁ VEM NO DESENHO: o PNG tem os cantos transparentes, então aqui não se arredonda nada. A
 * estampa tem cor própria, e o ícone lê nos dois temas sem versão por tema. O original (1024 px) mora
 * em `docs/design/rende.png`; a tela usa a cópia de 256 px de `public/brand/` (o nome leva a versão:
 * trocar o ícone troca o endereço, e nenhum cache mostra o velho). A aba do navegador usa
 * `src/app/icon.png`; o iPhone, `apple-icon.png`.
 *
 * Um `<img>` simples, e não o `next/image` de outro app nosso: o Rende não tem o `sharp`, e um arquivo
 * estático de 98 KB não precisa do otimizador. O tamanho é o px do protótipo (28 no topo, 22 no
 * cartão) vezes a escala do produto (`--font-scale`), como os outros ícones. `label` é o que o leitor
 * de tela anuncia; `null` quando o link em volta já diz aonde vai.
 */

import { iconSize } from './icon';

/** O ícone de 256 px (o dobro do maior uso, para a tela de retina). */
const SRC = '/brand/rende-icon-v1-256.png';

export interface AppMarkProps {
  /** Lado do quadrado, no px do protótipo. */
  readonly size?: number;
  readonly className?: string;
  readonly label?: string | null;
}

export function AppMark({ size = 28, className = '', label = 'Rende' }: AppMarkProps) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- arquivo estático pequeno; o otimizador do Next pediria o `sharp`.
    <img alt={label ?? ''} aria-hidden={label === null ? true : undefined} className={`block flex-none ${className}`} draggable={false} src={SRC} style={iconSize(size)} />
  );
}
