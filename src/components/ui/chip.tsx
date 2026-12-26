/**
 * A pílula de dado (copiada do Planner, `src/components/ui/chip.tsx`) — o chip do HeroUI por
 * dentro, pintado com os tokens da casa.
 *
 * ─────────────── COR É DADO, NÃO TEMA ───────────────
 * Quem escolhe a cor da pílula é o que ela diz (o estado de um job, de uma máquina), nunca a tela
 * nem a pessoa. É isso que faz a leitura se aprender uma vez e valer para o produto inteiro.
 *
 * ─────────────── OS TONS DO RENDE ───────────────
 * No Planner os tons eram os tipos do Gantt (review, feedback, deadline…) com borda. Aqui eles são
 * os PAPÉIS da paleta de outro app nosso, e sem borda (o desenho de outro app nosso: "separar por cor, não por
 * borda"):
 *   `brand`        roxo — o que está andando, ou é novo (renderizando);
 *   `positive`     azul — o que deu certo (pronto, entregue);
 *   `caution`      laranja — atenção (uma tarefa que tentou de novo, uma máquina sumida);
 *   `destructive`  vermelho — o que falhou;
 *   `neutral`      o que espera (na fila, pausado).
 * O mapa de cada estado do banco para um tom nasce junto com a tabela do estado (o job e a
 * máquina ainda não existem), e mora num lugar só, como o `ITEM_STATUS_TONE` do Planner morava.
 * O `TypeChip` e o `StatusChip` do Planner não vieram: eram os enums do cronograma.
 *
 * ─────────────── COMO O HEROUI E A NOSSA PALETA SE ENCONTRAM ───────────────
 * O `.chip` do HeroUI lê duas variáveis próprias, `--chip-bg` e `--chip-fg`. As classes
 * `.ui-chip--<tom>` do `globals.css` publicam `--chip-fill` e `--chip-ink`. A ponte é uma linha
 * de `style` — a mesma para todos os tons — que liga um par no outro no próprio elemento. A
 * tabela tom → token continua morando num lugar só, o `globals.css`.
 *
 * SEM `'use client'`: quem é client aqui é o `Chip` do HeroUI, que recebe nossos elementos como
 * `children` — o caminho suportado. Uma tela de servidor pode desenhar a pílula sem virar client.
 *
 * O rótulo chega pronto do call site. Este arquivo não escreve texto.
 */

import { Chip as HeroChip } from '@heroui/react';
import type { CSSProperties, ReactNode } from 'react';

export type ChipTone = 'neutral' | 'brand' | 'positive' | 'caution' | 'destructive';

export type ChipSize = 'sm' | 'md';

export interface ChipProps {
  readonly tone?: ChipTone;
  /** `sm` é o da tabela (20px); `md` é o de formulário (24px). */
  readonly size?: ChipSize;
  /** Um ponto da cor cheia antes do rótulo. */
  readonly dot?: boolean;
  /**
   * Texto do `title` nativo, quando o rótulo pode ser truncado. O chip do HeroUI é um `<span>`
   * que repassa as props, então ele CHEGA no DOM.
   */
  readonly title?: string;
  readonly className?: string;
  readonly children: ReactNode;
}

/** A ponte de nomes. Uma só para todos os tons: quem escolhe a cor é a classe `.ui-chip--<tom>`. */
const PONTE = { '--chip-bg': 'var(--chip-fill)', '--chip-fg': 'var(--chip-ink)' } as CSSProperties;

export function Chip({ tone = 'neutral', size = 'sm', dot, title, className, children }: ChipProps) {
  return (
    <HeroChip
      // `overflow-hidden` no rótulo é o que zera o mínimo automático do item de flex — sem ele o
      // `text-ellipsis` não tem onde cortar e a pílula empurra a coluna.
      className={`ui-chip--${tone} max-w-full whitespace-nowrap${className === undefined ? '' : ` ${className}`}`}
      size={size}
      style={PONTE}
      title={title}
      // Inerte enquanto a ponte estiver ligada (o `style` vence qualquer camada): `soft` é o
      // tratamento do HeroUI que descreve o que a pílula é, e é para ele que ela degrada se a
      // ponte sair um dia.
      variant="soft"
    >
      {dot === true ? <span aria-hidden="true" className="ui-chip__dot" /> : null}
      <HeroChip.Label className="overflow-hidden text-ellipsis">{children}</HeroChip.Label>
    </HeroChip>
  );
}
