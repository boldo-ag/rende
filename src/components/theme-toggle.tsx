'use client';

/**
 * O SELETOR DE TEMA — sol, lua e monitor, lado a lado.
 *
 * ─────────────────── POR QUE TRÊS BOTÕES, E NÃO UM `<select>` ───────────────────
 * O dono mandou o print de um seletor segmentado. A diferença não é enfeite: num `<select>`
 * os três estados custam dois gestos (abrir, escolher) e só um fica visível; aqui os três
 * estão na tela e a troca é um clique. Para uma escolha de três opções que a pessoa mexe e
 * volta atrás, isso é o desenho certo.
 *
 * ─────────────────── POR QUE ELE MORA FORA DA CASCA ───────────────────
 * Um controle só, que qualquer tela pode pôr onde quiser — no Rende, no menu do avatar (21/10/2026; antes, na
 * barra do topo, que ganhou o sininho dos alertas). Duas
 * telas respondendo à mesma pergunta com dois desenhos é a segunda envelhecendo calada.
 *
 * ─────────────────── TRÊS ESTADOS, NÃO DOIS ───────────────────
 * `system` segue o macOS; quem escolheu claro às 10h continua no claro quando o macOS vira
 * escuro às 18h. Quem nunca escolheu vê o escuro (`DEFAULT_THEME`, redesenho de 10/10/2026).
 *
 * O desenho é o segmentado do redesenho (`ui/segmented.tsx`): trilho `afundado`, o escolhido
 * em `elevado`.
 *
 * O rótulo continua existindo em `aria-label` — um ícone de monitor não diz "siga o
 * sistema" para quem ouve a tela.
 *
 * LEI 1: os três rótulos são em inglês.
 */

import { useSyncExternalStore } from 'react';

import { Icon } from '@/components/ui';
import { Segmented } from '@/components/ui/segmented';
import { DEFAULT_THEME, isThemeChoice, readStoredTheme, setTheme, THEME_CHOICES, watchSystemTheme, type ThemeChoice } from '@/lib/theme';

/** Os nomes que o leitor de tela lê. O ícone é o mesmo nome no mapa de `<Icon>`. */
const ROTULO: Readonly<Record<ThemeChoice, string>> = { light: 'Light', dark: 'Dark', system: 'System' };

/*
 * A ESCOLHA É UMA STORE EXTERNA, e o React trata assim. A fonte da verdade não é o React,
 * é o `localStorage` do navegador — ler no `useEffect` seria `setState` dentro de efeito,
 * uma cascata de render que o próprio ESLint recusa. `useSyncExternalStore` resolve de
 * quebra a hidratação: `system` no servidor (onde não há storage), o valor real no
 * primeiro render do cliente. A tela em si já está no tema certo desde antes do paint,
 * pelo script de boot.
 */
const ouvintes = new Set<() => void>();

function assinar(ouvinte: () => void): () => void {
  ouvintes.add(ouvinte);
  // O ouvinte do sistema operacional vive aqui, no único lugar com ciclo de vida de
  // navegador que não precisa de efeito. Ver a nota em `applyTheme`.
  const parar = watchSystemTheme();
  return () => {
    ouvintes.delete(ouvinte);
    parar();
  };
}

function noServidor(): ThemeChoice {
  return DEFAULT_THEME;
}

function escolher(next: ThemeChoice): void {
  setTheme(next);
  for (const ouvinte of ouvintes) ouvinte();
}

/** `labels`: o ícone e a palavra (no menu do avatar, desde 21/10/2026); sem ele, só o ícone. */
export function ThemeToggle({ className, labels = false }: { readonly className?: string; readonly labels?: boolean }) {
  const choice = useSyncExternalStore(assinar, readStoredTheme, noServidor);

  return (
    <Segmented
      className={className}
      item={labels ? 'h-[30px] flex-1 gap-[6px] fs-11.5' : 'h-[28px] flex-1'}
      label="Theme"
      onChange={(next) => {
        if (isThemeChoice(next)) escolher(next);
      }}
      options={THEME_CHOICES.map((option) => ({
        value: option,
        label: labels ? (
          <>
            <Icon name={option} size={13} />
            {ROTULO[option]}
          </>
        ) : (
          <Icon name={option} size={14} />
        ),
        ariaLabel: ROTULO[option],
        title: ROTULO[option],
      }))}
      value={choice}
    />
  );
}
