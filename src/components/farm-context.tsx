'use client';

/**
 * O que esta instalação tem (`src/lib/farm.ts`), para os componentes do navegador: o layout lê o ambiente no servidor e
 * põe aqui. Num componente de servidor, chame `farmOf()` direto.
 */

import { createContext, useContext, type ReactNode } from 'react';

import type { Farm } from '@/lib/farm';

const FarmContext = createContext<Farm>({ company: null, rentals: false, upscale: false, drive: false, desktop: false });

export function FarmProvider({ farm, children }: { readonly farm: Farm; readonly children: ReactNode }) {
  return <FarmContext.Provider value={farm}>{children}</FarmContext.Provider>;
}

export const useFarm = (): Farm => useContext(FarmContext);
