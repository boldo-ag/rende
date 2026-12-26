'use client';

/**
 * O modal. Um só, para o produto inteiro — e agora ele é o `Modal` do HeroUI por dentro.
 *
 * ─────────────────── O `<dialog>` NATIVO SAIU, E O QUE ELE ENTREGAVA NÃO ───────────────────
 * A versão anterior deste arquivo defendia o `showModal()` do browser com um argumento que
 * continua verdadeiro: foco preso, `Esc` fechando, resto da página inerte para leitor de
 * tela, camada acima de qualquer `z-index` — tudo pela plataforma, sem 12KB e sem uma
 * segunda ideia de "camada". O que mudou não foi o argumento, foi a escolha: usar o
 * HeroUI por inteiro. O desenho passa a ser do HeroUI, e o `<dialog>`
 * nativo não sabe vestir o desenho de outra pessoa sem virar CSS paralelo.
 *
 * A troca só é honesta porque os quatro comportamentos foram CONFERIDOS no pacote instalado,
 * não presumidos da documentação. O `Modal` do HeroUI é o `ModalOverlay` do React Aria, que
 * chama `useModalOverlay` — e é lá dentro que moram, um por um:
 *   · foco preso e devolvido ao sair → `useOverlayFocusContain()` + `<FocusScope restoreFocus contain>`
 *   · `Esc` → `useOverlay`, e ele desliga com `isKeyboardDismissDisabled`
 *   · resto da página inerte → `ariaHideOutside()`
 *   · fundo que não rola → `usePreventScroll()`
 * Se um dia isso deixar de ser verdade, o sintoma é acessibilidade quebrando em silêncio —
 * por isso ficou escrito aqui onde procurar.
 *
 * ─────────────────── A LEI DO OVERLAY CONTINUA DE PÉ ───────────────────
 * Este componente é CONTROLADO: ele não guarda `open`, não fecha sozinho ao escolher uma
 * opção lá dentro, e a única coisa que faz é avisar (`onClose`) quando a pessoa pediu para
 * sair. O `onOpenChange` do React Aria dispara com `true` e com `false`; só o `false`
 * interessa, e ele vira `onClose()`. Um painel que se fecha em resposta a uma escolha é o
 * defeito que o design system registra com quatro call sites e a recomendação de tirar o
 * parâmetro, não as chamadas.
 *
 * `dismissable={false}` (o wizard com trabalho em voo, e o futuro O9 `<DestructiveConfirm>`)
 * vira DOIS booleanos do React Aria, porque lá o clique fora e o `Esc` são chaves separadas:
 * `isDismissable={false}` e `isKeyboardDismissDisabled={true}`. Some junto o ✕, como antes.
 *
 * ─────────────────── POR QUE `Modal` E NÃO `AlertDialog` ───────────────────
 * O HeroUI tem os dois, e o `AlertDialog` é melhor para UM dos sete call sites (o "Delete
 * this day off?"): ele já nasce com `role="alertdialog"`, `isDismissable={false}` e
 * `isKeyboardDismissDisabled={true}` por default, que é exatamente a etiqueta de uma
 * confirmação destrutiva. Os outros seis são formulário e wizard — anunciar um formulário
 * de 880px como alerta é mentir para o leitor de tela —, e o `AlertDialog` ainda não tem a
 * variante `scroll`, sem a qual o corpo do wizard não rola dentro do painel. Um `<Dialog>`
 * só não vira os dois papéis sem uma prop nova, e prop nova mexe em call site. Então:
 * `Modal` aqui, e o `AlertDialog` quando o O9 nascer como componente próprio.
 *
 * ─────────────────── AS LARGURAS SÃO DA CASA, A COR DO FUNDO NÃO ───────────────────
 * O `size` do HeroUI é `sm 384 · md 448 · lg 512`; o nosso é `sm 420 · md 560 · lg 880`.
 * Não é detalhe de gosto: o wizard do workback é uma grade desenhada para 880, e 512
 * quebraria a tela. Por isso `size` não é repassado — a largura chega por classe utilitária,
 * que vence o `.modal__dialog--md` do HeroUI porque `@layer utilities` vem depois de
 * `@layer components` (a ordem está declarada no topo de `globals.css`, e não é acidente).
 * As classes precisam ser LITERAIS: o Tailwind lê o código-fonte, e uma classe montada por
 * template some do CSS sem nenhum erro.
 *
 * O que se perde, e é perda real: o scrim. O design system decidiu que "scrim de dispensar é
 * quase transparente, não um preto a meia opacidade — a topologia de gesto é idêntica e o
 * visual escurecido some" (`--scrim`, preto 6%/20%). O backdrop do HeroUI é preto 50%/56%.
 * A correção NÃO é uma classe aqui: é uma linha em `globals.css` fazendo `--backdrop:
 * var(--scrim)`, do mesmo jeito que o `--accent` já foi trazido para o roxo da empresa. Até
 * ela existir, o modal abre com a cortina da casa dos outros.
 *
 * Também some o título de 18px em Barlow display: o `Modal.Heading` é `text-base font-medium`,
 * e isso é o desenho do HeroUI, a escolha de cima.
 *
 * Lei 1: nada aqui produz texto. Título, rótulo de botão e corpo chegam do call site, em
 * inglês — inclusive o `aria-label="Close"`, que vem pronto do `CloseButton` do HeroUI.
 */

import { Modal } from '@heroui/react';
import type { ReactNode } from 'react';

import { Icon } from './icon';

export type DialogSize = 'sm' | 'md' | 'lg';

/** Ver o cabeçalho: literal, sempre — o Tailwind não enxerga classe montada em runtime. */
const LARGURA: Readonly<Record<DialogSize, string>> = {
  sm: 'max-w-[420px]',
  md: 'max-w-[560px]',
  lg: 'max-w-[880px]',
};

export interface DialogProps {
  readonly open: boolean;
  /** Chamado quando a pessoa pediu para sair: `Esc`, clique no scrim, botão ✕. */
  readonly onClose: () => void;
  readonly title: string;
  /** `sm` 420px (confirmação, O6) · `md` 560px (wizard) · `lg` 880px. */
  readonly size?: DialogSize;
  readonly dismissable?: boolean;
  /** A barra de ações. Fica à direita; a ação primária é a última. */
  readonly footer?: ReactNode;
  readonly children: ReactNode;
}

export function Dialog({
  open,
  onClose,
  title,
  size = 'md',
  dismissable = true,
  footer,
  children,
}: DialogProps) {
  return (
    <Modal.Backdrop
      isDismissable={dismissable}
      isKeyboardDismissDisabled={!dismissable}
      isOpen={open}
      onOpenChange={(next) => {
        // Só a saída interessa: a abertura é sempre do call site, que é quem tem o `open`.
        if (!next) onClose();
      }}
    >
      <Modal.Container>
        <Modal.Dialog className={`${LARGURA[size]} rounded-surface bg-card shadow-pop`}>
          {/*
            O ✕ vem ANTES do cabeçalho de propósito. Ele é `position: absolute`, mas continua
            sendo irmão no DOM, e o espaçamento do HeroUI é feito de `.modal__header +
            .modal__body` — pô-lo no meio dos dois apaga a regra e o corpo cola no título.
          */}
          {dismissable ? <Modal.CloseTrigger><Icon name="close" /></Modal.CloseTrigger> : null}
          <Modal.Header>
            <Modal.Heading className="truncate fs-12.5 font-semibold">{title}</Modal.Heading>
          </Modal.Header>
          <Modal.Body>{children}</Modal.Body>
          {footer === undefined ? null : <Modal.Footer>{footer}</Modal.Footer>}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
