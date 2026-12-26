'use client';

/**
 * Aberta ou fechada: a barra dos jobs (`jobs-frame.tsx`), lembrada nesta máquina. Copiado de outro app nosso
 * (`src/components/use-sidebar.ts`), que veio do Planner.
 *
 * O estado nasce do SERVIDOR (a página lê o cookie e passa `initialOpen`): a página já chega
 * desenhada do jeito que a pessoa deixou, sem abrir e fechar na frente dela. Mudar grava o cookie — o
 * próximo carregamento, em qualquer aba, respeita.
 *
 * ⌘\ (Ctrl+\ fora do Mac) é o atalho de "mostrar/esconder a barra lateral" do VS Code, do Linear e do
 * Notion; nenhum atalho do Rende usa essa tecla.
 */

import { useCallback, useEffect, useState } from 'react';

import { SIDEBAR_COOKIE, SIDEBAR_COOKIE_MAX_AGE } from '@/lib/jobs/sidebar-view';

export function useSidebar(initialOpen: boolean): { readonly open: boolean; readonly toggle: () => void } {
  const [open, setOpen] = useState(initialOpen);

  const toggle = useCallback(() => {
    setOpen((before) => {
      const after = !before;
      document.cookie = `${SIDEBAR_COOKIE}=${after ? 'open' : 'closed'}; path=/; max-age=${SIDEBAR_COOKIE_MAX_AGE}; SameSite=Lax`;
      return after;
    });
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== '\\' || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      event.preventDefault();
      toggle();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggle]);

  return { open, toggle };
}
