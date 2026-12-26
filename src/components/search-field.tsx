'use client';

/**
 * A BUSCA (copiada de outro app nosso, `src/components/search-field.tsx`, 21/10/2026): a pílula `afundado` de
 * 34px com a lupa (13px, `tinta-3`) e o texto de 12px, com o × de limpar (20px, `elevado`) quando tem
 * texto. No Rende, "Search jobs" na lista de jobs.
 *
 * "/" em qualquer lugar da tela (fora de um campo) chega nela, e Esc limpa e sai — o atalho de
 * sempre do Frame.io e do GitHub.
 */

import { useEffect, useRef } from 'react';

import { Icon } from '@/components/ui';

export interface SearchFieldProps {
  readonly value: string;
  readonly onChange: (value: string) => void;
  /** O texto de dentro, que também é o nome para quem lê a tela ("Search this project"). */
  readonly placeholder: string;
  /** O × de limpar, quando tem texto. */
  readonly clearable?: boolean;
  /** A largura (e o lugar, no celular) quem decide é a linha onde ela mora. */
  readonly className?: string;
}

const typing = (target: EventTarget | null): boolean => target instanceof Element && target.closest('input, textarea, select, [contenteditable="true"]') !== null;

export function SearchField({ value, onChange, placeholder, clearable = false, className = 'w-[240px]' }: SearchFieldProps) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey || typing(event.target)) return;
      event.preventDefault();
      input.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <label className={`flex h-[34px] max-w-full items-center gap-[8px] rounded-full bg-sunken ${clearable ? 'px-[12px]' : 'px-[13px]'} ${className}`}>
      <Icon className="text-fg-tertiary" name="search" size={13} />
      <input
        aria-label={placeholder}
        className="h-full min-w-0 flex-1 border-0 bg-transparent p-0 fs-12 text-fg outline-none placeholder:text-fg-muted [&::-webkit-search-cancel-button]:hidden"
        data-search-field=""
        onChange={(event) => onChange(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          onChange('');
          event.currentTarget.blur();
        }}
        placeholder={placeholder}
        ref={input}
        type="search"
        value={value}
      />
      {clearable && value !== '' ? (
        <button aria-label="Clear the search" className="flex size-[20px] flex-none cursor-pointer items-center justify-center rounded-full bg-raised text-fg-secondary" onClick={() => onChange('')} type="button">
          <Icon name="close" size={13} />
        </button>
      ) : null}
    </label>
  );
}
