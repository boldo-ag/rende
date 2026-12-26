/**
 * O estado vazio (copiado do Planner, `src/components/ui/empty.tsx`). Por dentro, o `EmptyState`
 * do HeroUI; por fora, a mesma assinatura do Planner.
 *
 * ELE NÃO DESENHA SUPERFÍCIE NENHUMA — ocupa a área que já existe e centraliza glifo, título e
 * ação. Ele é o CONTEÚDO de uma superfície que já está na tela, seja painel, cartão ou canvas.
 *
 * ─────────────── O QUE O HEROUI TROUXE, E É POUCO ───────────────
 * O `EmptyState` deles NÃO é composto: é uma `div` só, com a classe `.empty-state` (8px de
 * respiro, `--text-sm`, `--muted`). Por isso o corpo do vazio continua nosso: a coluna
 * centralizada, o glifo, o título em Barlow e o parágrafo de 44ch (`.ui-empty*`, no
 * `globals.css`).
 *
 * QUEM SEGURA O DESENHO É A ORDEM DA CASCATA: `.ui-empty` e `.empty-state` têm a MESMA
 * especificidade e moram os dois em `@layer components`. Vence quem vem depois, e a nossa folha
 * vem depois porque `globals.css` importa `@heroui/styles` antes do bloco de componentes.
 *
 * SEM `'use client'`, de propósito: as telas de servidor (`/jobs`, `/machines`) renderizam este
 * vazio. Quem é client é o `EmptyState`, que recebe nossos elementos como `children`.
 *
 * O TÍTULO É BARLOW EM 18px, o piso da fonte de display ("Barlow nunca abaixo de 18px").
 *
 * TRÊS FRASES, NÃO UMA: `title` diz o que não tem; `description` diz por quê ou o que vem;
 * `action` é o caminho de saída, opcional. Todas chegam do call site, em inglês. (O `EmptyState`
 * do HeroUI tem UMA frase própria, "No results found", quando `children` é vazio — nunca é: o
 * título está sempre lá.)
 */

import { EmptyState } from '@heroui/react';
import type { ReactNode } from 'react';

import { Icon, type IconName } from './icon';

export interface EmptyProps {
  /** O NOME do ícone, não o desenho: dois vazios da mesma ideia não escolhem glifos diferentes. */
  readonly icon?: IconName;
  /** O texto do CABEÇALHO. */
  readonly title: string;
  readonly description?: string;
  readonly action?: ReactNode;
  readonly className?: string;
}

export function Empty({ icon, title, description, action, className }: EmptyProps) {
  return (
    // O `EmptyState` passa a `className` pelo `tailwind-merge` deles; `ui-empty` não é classe do
    // Tailwind, então atravessa inteira e continua ganhando da `.empty-state`.
    <EmptyState className={className === undefined ? 'ui-empty' : `ui-empty ${className}`}>
      {icon === undefined ? null : (
        <span aria-hidden="true" className="ui-empty__icon">
          <Icon name={icon} size="lg" />
        </span>
      )}
      <h2 className="ui-empty__title">{title}</h2>
      {description === undefined ? null : <p className="ui-empty__body">{description}</p>}
      {action}
    </EmptyState>
  );
}
