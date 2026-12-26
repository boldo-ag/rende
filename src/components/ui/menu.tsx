'use client';

/**
 * O MENU do redesenho de 10/10/2026 — "popover leve ancorado no botão" (regra 2 do handoff): a
 * ordem dos arquivos, o Upload, o status e a versão no player, a conta no avatar.
 *
 * Por dentro é o `Dropdown` do HeroUI (React Aria: teclado, foco, fechar no clique fora — a
 * "camada de fechar" que o protótipo faz com um `div` fixo, armadilha 5 do README); por fora é o
 * desenho: `elevado`, canto 14, 6px de respiro, a sombra `0 12px 32px`, itens de 32px com canto 9
 * e o hover `hover`. A marca de escolhido é o check roxo À ESQUERDA, como no protótipo — o item
 * sem marca guarda o lugar dela, e os rótulos ficam alinhados.
 *
 * As classes vencem as do HeroUI porque moram na camada `utilities`, acima da `components` dele.
 */

import { Dropdown } from '@heroui/react';
import type { ReactNode } from 'react';

import { Icon } from './icon';

export interface MenuItemSpec<K extends string> {
  readonly id: K;
  readonly label: ReactNode;
  /** O texto que o teclado procura (obrigatório quando `label` não é texto). */
  readonly text?: string;
  /** Um ícone de 14px à esquerda (o Upload). Exclui a marca de escolhido. */
  readonly icon?: ReactNode;
  /** Algo à direita (o check do status, a data da versão). */
  readonly end?: ReactNode;
  readonly danger?: boolean;
  readonly disabled?: boolean;
}

export interface MenuProps<K extends string> {
  /** O nome do menu para o leitor de tela. */
  readonly label: string;
  /** O que o botão mostra, e as classes dele (uma `pill(...)`, quase sempre). */
  readonly trigger: ReactNode;
  readonly triggerClassName: string;
  readonly triggerLabel?: string;
  readonly items: readonly MenuItemSpec<K>[];
  readonly onAction: (id: K) => void;
  /** Marca de escolhido à esquerda (a ordem). `undefined` = menu de ações, sem marca. */
  readonly selected?: K;
  readonly placement?: 'bottom end' | 'bottom start' | 'top start' | 'top end';
  /** Largura mínima e altura do item (com o respiro de cima e de baixo), como cada menu do protótipo pede. */
  readonly minWidth?: string;
  readonly itemHeight?: string;
  readonly isDisabled?: boolean;
}

export const MENU_POPOVER = 'rounded-r14 bg-raised p-[6px] shadow-pop';
const ITEM = 'flex min-h-0 cursor-pointer items-center gap-[8px] rounded-r9 px-[10px] fs-12 whitespace-nowrap hover:bg-ink-hover data-[focused=true]:bg-ink-hover data-[hovered=true]:bg-ink-hover';

function Check({ on }: { readonly on: boolean }) {
  return (
    <Icon className={on ? 'text-brand-text' : 'text-transparent'} name="done" size={14} />
  );
}

export function Menu<K extends string>({ label, trigger, triggerClassName, triggerLabel, items, onAction, selected, placement = 'bottom end', minWidth = 'min-w-[180px]', itemHeight = 'h-[32px] py-0', isDisabled }: MenuProps<K>) {
  return (
    <Dropdown>
      <Dropdown.Trigger aria-label={triggerLabel} className={triggerClassName} isDisabled={isDisabled}>
        {trigger}
      </Dropdown.Trigger>
      <Dropdown.Popover className={`${MENU_POPOVER} ${minWidth}`} offset={6} placement={placement}>
        <Dropdown.Menu
          aria-label={label}
          className="flex flex-col gap-[2px] p-0"
          onAction={(key) => onAction(String(key) as K)}
          {...(selected === undefined ? {} : { selectedKeys: new Set([selected]), selectionMode: 'single' as const })}
        >
          {items.map((item) => (
            <Dropdown.Item
              className={`${ITEM} ${itemHeight} ${item.danger === true ? 'text-destructive' : 'text-fg'}`}
              id={item.id}
              isDisabled={item.disabled}
              key={item.id}
              textValue={item.text ?? (typeof item.label === 'string' ? item.label : item.id)}
            >
              {selected === undefined ? item.icon : <Check on={item.id === selected} />}
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              {item.end}
            </Dropdown.Item>
          ))}
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}
