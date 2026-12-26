'use client';

/**
 * A casca da tabela densa (copiada do Planner, `src/components/ui/table.tsx`). Linha de 30px,
 * fonte 13, `tabular-nums`: a lista de jobs e a de máquinas são tabelas que a pessoa varre, e a
 * densidade é o que faz caber a fila inteira sem rolar.
 *
 * O QUE ESTE ARQUIVO É, E O QUE ELE NÃO É
 * Ele é `<table>` com estados e ritmo resolvidos. Ele NÃO conhece coluna, nem ordenação, nem
 * grupo, nem seleção: a tela faz isso e passa o resultado para cá.
 *
 * `<table>` DE VERDADE, E NÃO UMA GRADE DE `<div>`
 * A tabela semântica entrega navegação de leitor de tela, cabeçalho associado à célula, seleção
 * de texto e `⌘C` de um trecho sem uma linha de código.
 *
 * ESTADO DA LINHA — a mesma escada do botão, na mesma ordem:
 * `active (pressed) > selected > hover > transparente`. Escrita em `globals.css` com
 * especificidade igual, porque quem decide é a ordem de fonte.
 *
 * NO RENDE: as classes `ui-table*` vieram junto no `globals.css` de outro app nosso (que as herdou do
 * Planner), com as linhas de dentro e sem a de fora — o desenho "sem bordas" de outro app nosso. O grupo
 * (`TableGroupRow`) e a célula editável (`CellInput`) ficaram: são genéricos, e a fila por
 * projeto vai querer o grupo.
 *
 * Nenhum texto nasce aqui.
 */

import type {
  ComponentPropsWithRef,
  CSSProperties,
  ReactNode,
  TdHTMLAttributes,
  ThHTMLAttributes,
} from 'react';
import { Icon } from './icon';

export type CellAlign = 'start' | 'end';

export interface TableScrollProps {
  /** Grade dentro de um card (Inspector, wizard). Sem isso ela é plana no canvas. */
  readonly card?: boolean;
  readonly className?: string;
  readonly children: ReactNode;
}

export interface TableProps {
  /** Rótulo da tabela para leitor de tela, quando não há um `<caption>` visível. */
  readonly label?: string;
  readonly className?: string;
  /** As larguras travadas da grade chegam por aqui: `minWidth` e `--pin-start-offset`. */
  readonly style?: CSSProperties;
  readonly children: ReactNode;
}

export interface TableRowProps {
  readonly selected?: boolean;
  /** A linha do cursor de teclado — o `pressed` da escada. */
  readonly active?: boolean;
  readonly onClick?: () => void;
  readonly className?: string;
  readonly children: ReactNode;
}

/**
 * A cor da lane, entregue à CSS como `--lane-color`.
 *
 * Ela é dado do usuário e por isso não pode virar classe: quem escolhe é a lane,
 * não o tema. O `as CSSProperties` existe porque `CSSProperties` não tem índice
 * para propriedade customizada — é o padrão que o próprio React documenta, e a
 * alternativa seria `any`, que a lei 6 recusa.
 */
function laneStyle(color: string | null | undefined): CSSProperties | undefined {
  return color === undefined || color === null
    ? undefined
    : ({ '--lane-color': color } as CSSProperties);
}

// `align` sai do tipo nativo: o atributo HTML legado só conhece `left|right|center`,
// e o nosso é lógico (`start`/`end`), para a grade funcionar em RTL sem exceção.
export interface TableHeaderCellProps
  extends Omit<ThHTMLAttributes<HTMLTableCellElement>, 'align' | 'className'> {
  readonly align?: CellAlign;
  /** Direção corrente, quando a coluna participa da ordenação. */
  readonly sort?: 'asc' | 'desc';
  readonly onSort?: () => void;
  readonly className?: string;
  readonly children?: ReactNode;
}

export interface TableCellProps
  extends Omit<TdHTMLAttributes<HTMLTableCellElement>, 'align' | 'className'> {
  readonly align?: CellAlign;
  readonly muted?: boolean;
  /** Célula de chip ou de ícone: respiro menor, para a coluna não inchar. */
  readonly tight?: boolean;
  readonly className?: string;
  readonly children?: ReactNode;
}

export interface TableGroupRowProps {
  readonly colSpan: number;
  readonly label: ReactNode;
  /**
   * A cor do grupo, já resolvida em `var(--token)` pelo call site — a tabela não
   * sabe o que é uma lane. Ela vira o TRILHO da borda inicial da faixa, e a mesma
   * `--lane-color` pode ser posta nas linhas do grupo para o trilho descer por
   * elas. Sem cor, o trilho fica transparente e a coluna continua alinhada.
   */
  readonly color?: string | null;
  /** `12 items · 3 late · Sep 24–Oct 9` — o sumário fica no header, não no rodapé. */
  readonly summary?: ReactNode;
  /**
   * A tabela tem uma coluna grudada na ponta: a faixa do grupo devolve uma célula para
   * ela. Sem isso o `colSpan` passa POR BAIXO da coluna grudada e o fio dela quebra em
   * cada cabeçalho de grupo. O call site continua passando o `colSpan` honesto — a
   * subtração é conta da tabela, não de quem a usa.
   */
  readonly pinEnd?: boolean;
  /**
   * O que mora NA PONTA da faixa, dentro da célula da coluna grudada — hoje, o "+" da lane
   * (Add step). Só existe com `pinEnd`: é aquela célula que a recebe, e sem ela não há ponta.
   *
   * Na coluna grudada, e não no fim do `label`, pelo mesmo motivo do lápis das linhas: a
   * ação não pode depender da rolagem. Com a Lista rolada de lado, o fim do `label` sai de
   * cena; a célula grudada fica. E o "+" cai na MESMA coluna dos lápis, então o olho acha a
   * ação da lane onde já acha a ação de cada linha.
   *
   * Com ela, a célula deixa de ser `aria-hidden`: ali passa a haver um controle, e um
   * controle escondido do leitor de tela é um botão que metade das pessoas não encontra.
   * Sem ela, a marcação sai IGUAL à de antes — o rabo vazio, escondido.
   */
  readonly end?: ReactNode;
}

/** Com `ref` (React 19: é prop comum) — a linha que nasce pede o foco por ela. */
export type CellInputProps = ComponentPropsWithRef<'input'>;

export function TableScroll({ card, className, children }: TableScrollProps) {
  return (
    <div
      className={`ui-table-scroll${card === true ? ' ui-table-scroll--card' : ''}${className === undefined ? '' : ` ${className}`}`}
    >
      {children}
    </div>
  );
}

export function Table({ label, className, style, children }: TableProps) {
  return (
    <table aria-label={label} className={className === undefined ? 'ui-table' : `ui-table ${className}`} style={style}>
      {children}
    </table>
  );
}

export function TableHead({ children }: { readonly children: ReactNode }) {
  return <thead>{children}</thead>;
}

export function TableBody({ children }: { readonly children: ReactNode }) {
  return <tbody>{children}</tbody>;
}

export function TableRow({ selected, active, onClick, className, children }: TableRowProps) {
  return (
    <tr
      className={className === undefined ? 'ui-table__row' : `ui-table__row ${className}`}
      data-selected={selected === true ? 'true' : undefined}
      data-active={active === true ? 'true' : undefined}
      aria-selected={selected}
      onClick={onClick}
    >
      {children}
    </tr>
  );
}

/**
 * O cabeçalho ordenável é um `<button>` de verdade dentro do `<th>`, e não um
 * `onClick` no `<th>`: só o botão é alcançável por `Tab` e anunciado como
 * acionável. `aria-sort` mora no `<th>` porque é ali que a especificação o
 * espera.
 */
export function TableHeaderCell({
  align,
  sort,
  onSort,
  className,
  children,
  ...rest
}: TableHeaderCellProps) {
  return (
    <th
      {...rest}
      scope="col"
      aria-sort={sort === undefined ? undefined : sort === 'asc' ? 'ascending' : 'descending'}
      className={`${align === 'end' ? 'ui-table__cell--numeric' : ''}${className === undefined ? '' : ` ${className}`}`}
    >
      {onSort === undefined ? (
        children
      ) : (
        <button type="button" className="ui-table__sort" onClick={onSort}>
          {children}
          {sort === 'asc' ? <Icon name="up" size="sm" /> : sort === 'desc' ? <Icon name="down" size="sm" /> : null}
        </button>
      )}
    </th>
  );
}

export function TableCell({ align, muted, tight, className, children, ...rest }: TableCellProps) {
  return (
    <td
      {...rest}
      className={`${align === 'end' ? 'ui-table__cell--numeric ' : ''}${muted === true ? 'ui-table__cell--muted ' : ''}${tight === true ? 'ui-table__cell--tight ' : ''}${className ?? ''}`.trim()}
    >
      {children}
    </td>
  );
}

export function TableGroupRow({ colSpan, label, color, summary, pinEnd, end }: TableGroupRowProps) {
  // `null` conta como ausência: é o que o render prop do editor devolve quando não há "+"
  // para aquela lane, e uma célula vazia sem `aria-hidden` seria ruído para o leitor de tela.
  const ponta = end ?? null;
  return (
    <tr className="ui-table__group" style={laneStyle(color)}>
      <td colSpan={pinEnd === true ? colSpan - 1 : colSpan}>
        <span className="ui-table__group-bar">
          {label}
          {summary === undefined ? null : <span className="ui-table__group-summary">{summary}</span>}
        </span>
      </td>
      {pinEnd === true ? (
        <td aria-hidden={ponta === null ? 'true' : undefined} className="ui-table__cell--pin-end">
          {/* O pedaço da faixa que fica debaixo da coluna grudada — sem ele o cinza
              termina antes da borda direita. Ver a nota em `globals.css`. Com uma ação,
              o MESMO pedaço a carrega: o cinza continua de ponta a ponta. */}
          {ponta === null ? (
            <span className="ui-table__group-bar--tail" />
          ) : (
            <span className="ui-table__group-bar--tail ui-table__group-bar--tail-action">{ponta}</span>
          )}
        </td>
      ) : null}
    </tr>
  );
}

/**
 * O input que vive dentro de uma célula. Controlado pela tela — quem sabe o que
 * é uma edição válida é o comando em `src/lib`, nunca a casca.
 *
 * O teclado contínuo do §5.9.10 (`Enter` desce, `Tab` vai para a direita, `Esc`
 * cancela) é da grade, não do input: uma célula não sabe quem é a de baixo. A
 * tela põe o `onKeyDown` aqui.
 */
export function CellInput({ className, ...rest }: CellInputProps) {
  // O `className` do call site SOMA, não substitui: a célula continua com o desenho do
  // kit e ganha só o que ela pediu — largura, quase sempre. Antes ele era descartado em
  // silêncio, e a chamada que pedia 52px recebia a largura cheia sem nada avisar.
  return <input {...rest} className={className === undefined ? 'ui-cell-input' : `ui-cell-input ${className}`} />;
}
