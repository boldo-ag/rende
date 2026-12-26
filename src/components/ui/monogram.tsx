/**
 * O AVATAR do redesenho de 10/10/2026: um círculo cheio com as iniciais em branco, ou a
 * foto quando a pessoa tem uma — círculo de verdade, como tudo que é `rounded-full` (o squircle é
 * só dos cantos; `globals.css`). A cor diz de que lado a pessoa está, como no protótipo:
 *
 *   `team`    roxo-barra — a empresa (o "AD" do topo, a bolha do recado, os autores do time);
 *   `client`  azul-escuro — quem veio pelo link ou pela sala;
 *   `plum`    magenta-cheio — a terceira cor das bolinhas da linha do tempo do player;
 *   `gray`    neutro-cheio — o segundo rosto de uma fileira de rostos.
 *
 * O tamanho é o px do desenho (18, 22, 28, 30…), e a letra segue a tabela do protótipo: 18 → 8px
 * em 700, 22 → 9px em 700, 28 e 30 → 10px em 600 (maior que isso, um terço do lado).
 */

import { monogram } from '@/lib/monogram';

import { iconSize } from './icon';

export type MonogramTone = 'team' | 'client' | 'plum' | 'gray';

const TONE: Readonly<Record<MonogramTone, string>> = {
  team: 'bg-brand-avatar',
  client: 'bg-positive-deep',
  plum: 'bg-plum',
  gray: 'bg-pending',
};

export interface MonogramProps {
  readonly name: string | null;
  readonly email?: string;
  readonly image?: string | null;
  readonly size: number;
  readonly tone?: MonogramTone;
  /** O que o leitor de tela lê; vazio quando o nome já está escrito ao lado. */
  readonly label?: string;
  readonly className?: string;
}

function letter(size: number): { readonly fontSize: number; readonly fontWeight: number } {
  if (size <= 18) return { fontSize: 8, fontWeight: 700 };
  if (size <= 24) return { fontSize: 9, fontWeight: 700 };
  return { fontSize: Math.max(10, Math.round(size / 3)), fontWeight: 600 };
}

export function Monogram({ name, email = '', image = null, size, tone = 'team', label, className = '' }: MonogramProps) {
  // O px do protótipo vezes a escala do produto (`--font-scale`): o avatar cresce com a letra.
  const { fontSize, fontWeight } = letter(size);
  const style = { ...iconSize(size), fontSize: `calc(${fontSize}px * var(--font-scale))`, fontWeight };
  return (
    <span
      aria-hidden={label === undefined ? true : undefined}
      aria-label={label}
      className={`inline-flex flex-none select-none items-center justify-center overflow-hidden rounded-full leading-none text-on-solid ${TONE[tone]} ${className}`}
      role={label === undefined ? undefined : 'img'}
      style={style}
      title={label}
    >
      {image === null || image === '' ? (
        monogram(name, email)
      ) : (
        // A foto do Google vem de fora e já é pequena: `<img>` simples, sem otimizador.
        // eslint-disable-next-line @next/next/no-img-element
        <img alt="" className="size-full object-cover" referrerPolicy="no-referrer" src={image} />
      )}
    </span>
  );
}
