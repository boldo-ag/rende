'use client';

/**
 * O toast, e a fila dele — que agora é a fila do HeroUI.
 *
 * PARA QUE ELE SERVE NESTE PRODUTO, EXATAMENTE
 * Toda edição é otimista e aplica em menos de 16ms (§5.9.1) — logo, o toast
 * quase nunca é "salvo com sucesso". Ele existe para os dois casos em que a
 * pessoa PRECISA saber de algo que já aconteceu:
 *
 *  · a escrita otimista voltou com `409` de `rev` e a tela teve que recarregar;
 *  · uma ação destrutiva aconteceu e há uma janela para desfazer.
 *
 * OS 8 SEGUNDOS DO DESTRUTIVO são do plano (§5.1, linha "Undo"), e a segunda
 * metade daquela linha é a que importa: **o histórico sobrevive ao toast**. O
 * `⌘Z` continua desfazendo depois que ele some. Um toast que é a única chance de
 * desfazer é o defeito do Monday, não a solução dele.
 *
 * POR QUE A FILA MORA AQUI E NÃO EM CADA TELA
 * Porque duas telas com a própria lista de toasts empilham dois viewports em
 * cantos diferentes na primeira semana. É a mesma razão do botão único.
 *
 * ─────────────────── O QUE A TROCA PELO HEROUI MUDOU ───────────────────
 * O `useState` que era a fila SAIU. Quem guarda, conta o tempo e desenha agora é o
 * `Toast.Provider` do HeroUI com o singleton `toast()` dele por trás. A assinatura
 * de fora não mudou uma letra: `useToast()` continua devolvendo `{ show, dismiss }`
 * e os dez call sites continuam escrevendo `tone`, `durationMs`, `actionLabel`.
 *
 * O cabeçalho antigo listava três coisas deixadas de fora DE PROPÓSITO — pausa no
 * hover, limite de empilhamento, animação de saída. As três vieram junto na troca:
 * a região do React Aria pausa os relógios no hover e no foco, mostra três de cada
 * vez e anima com View Transitions. É o melhor troco que esta migração deu.
 *
 * O MAPA DOS TONS: `neutral → default`, `success → success`, `error → danger`. O
 * HeroUI ainda tem `accent` e `warning`; nenhum dos dois tem uso hoje, e inventar
 * tom aqui é inventar decisão de quem desenha a tela.
 *
 * O QUE SE PERDEU, E É REAL: o `role` deixou de ser nosso. Nós dávamos `alert`
 * (interrompe o leitor de tela) só ao erro, e `status` (espera a pausa) ao resto. O
 * React Aria põe `role="alert"` no conteúdo de TODO toast — então "Link copied."
 * passa a interromper a leitura igual a um erro. É barulho de acessibilidade, não
 * defeito, e é o preço de não reescrever a região deles. Se um dia incomodar, a
 * saída é o par controlado abaixo, não um fork da região.
 *
 * Lei 1: nada aqui produz texto; toda mensagem chega do call site, em inglês.
 */

import { Toast as HeroToast, toast as heroToast } from '@heroui/react';
import { createContext, useContext, useMemo } from 'react';
import type { ReactNode } from 'react';


export type ToastTone = 'neutral' | 'success' | 'error';

/** Neutro e sucesso somem em 4s; o destrutivo fica 8s (§5.1). */
export const TOAST_DURATION_MS = 4_000;
export const TOAST_DESTRUCTIVE_DURATION_MS = 8_000;

export interface ToastInput {
  readonly message: string;
  readonly tone?: ToastTone;
  /** `0` desliga o timer: o toast fica até alguém fechar. */
  readonly durationMs?: number;
  /** Uma ação, no máximo — "Undo" é o caso real. */
  readonly actionLabel?: string;
  readonly onAction?: () => void;
}

export interface ToastRecord extends ToastInput {
  readonly id: string;
}

export interface ToastApi {
  /** Devolve a chave do toast — é com ela que o Desfazer fecha o "Undo" de um gesto que já voltou. */
  readonly show: (toast: ToastInput) => string;
  readonly dismiss: (id: string) => void;
}

/** O vocabulário da casa de um lado, o do HeroUI do outro. Ver o mapa no cabeçalho. */
const TOM: Readonly<Record<ToastTone, 'default' | 'success' | 'danger'>> = { neutral: 'default', success: 'success', error: 'danger' };

const ToastContext = createContext<ToastApi | null>(null);

/**
 * A `chave` só existe depois que a fila aceita o toast, e o botão de ação precisa
 * dela para se fechar sozinho depois de rodar. Como o `onPress` só é lido no clique,
 * a variável já chegou lá atribuída — é isso que compra o fechamento automático sem
 * um segundo `useState` só para guardar id.
 */
function mostra(input: ToastInput): string {
  const { actionLabel, durationMs = TOAST_DURATION_MS, message, onAction, tone = 'neutral' } = input;
  let chave = '';
  // `preventFocusOnPress`: clicar no botão NÃO tira o foco de onde a pessoa estava. Sem
  // isto, o "Undo" de um apagar, clicado com uma célula aberta, fazia a célula perder o
  // foco, gravar — e o desfazer pegava a edição dela em vez do apagar.
  const acao = actionLabel === undefined ? undefined : { children: actionLabel, preventFocusOnPress: true, onPress: () => { onAction?.(); heroToast.close(chave); } };
  chave = heroToast(message, { actionProps: acao, timeout: durationMs, variant: TOM[tone] });
  return chave;
}

export function ToastProvider({ children }: { readonly children: ReactNode }) {
  const api = useMemo<ToastApi>(() => ({ show: mostra, dismiss: (id) => heroToast.close(id) }), []);

  return (
    <ToastContext value={api}>
      {children}
      {/* O aviso do redesenho de 10/10/2026 (o "X is back in R1 · Undo" da lixeira): pílula
          `elevado` no pé da tela, texto de 12px e a ação em roxo, sem ícone nem "fechar" — ele
          some sozinho. A pilha e as animações continuam as do HeroUI; o desenho é este. */}
      <HeroToast.Provider placement="bottom" width={420}>
        {({ toast }) => {
          const { title, actionProps, variant } = toast.content ?? {};
          return (
            <HeroToast className="mx-auto w-fit max-w-full items-center gap-[12px] rounded-full bg-raised py-[10px] pl-[16px] pr-[12px] shadow-pop" placement="bottom" toast={toast} variant={variant}>
              <HeroToast.Content className="min-w-0">
                <HeroToast.Title className={`fs-12 font-normal ${variant === 'danger' ? 'text-destructive' : 'text-fg'}`}>{title}</HeroToast.Title>
              </HeroToast.Content>
              {actionProps?.children === undefined ? null : (
                <HeroToast.ActionButton {...actionProps} className="h-auto min-w-0 cursor-pointer rounded-full bg-transparent px-[6px] py-0 fs-12 font-semibold text-brand-text hover:bg-transparent">
                  {actionProps.children}
                </HeroToast.ActionButton>
              )}
            </HeroToast>
          );
        }}
      </HeroToast.Provider>
    </ToastContext>
  );
}

/** Falha alto: um `show()` que não aparece na tela é pior que um erro de build. */
export function useToast(): ToastApi {
  const api = useContext(ToastContext);
  if (api === null) throw new Error('useToast must be used inside <ToastProvider>.');
  return api;
}
