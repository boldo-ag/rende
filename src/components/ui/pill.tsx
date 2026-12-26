/**
 * A PÍLULA — o botão do redesenho de 10/10/2026 (Claude Design).
 *
 * "Um botão cheio por tela" (regra 3 do handoff): o `filled` é a ação principal (New job, Render). O
 * resto é `paper`, o secundário — DESDE 16/10/2026 no padrão do Planner (o `secondary` do HeroUI): um
 * fundo próprio, o `elevado`, que aparece até dentro de um cartão, e o texto roxo em negrito. Antes
 * ele era `papel` com texto branco, a cor do cartão: dentro de um cartão (o Drive) virava só texto, e
 * o time não via onde clicar (o time). `paperDanger` é a ação que apaga ou para (Cancel, Delete):
 * vermelho-suave com texto vermelho. `paperOff` é o secundário que ainda não pode (um link que não
 * existe ainda, "Open in Drive" antes da entrega). `quiet` fica só para o Cancel de um diálogo, ao lado
 * do cheio; `danger` é o texto vermelho que ganha o fundo vermelho-suave no hover; `inert` é o cheio
 * que ainda não pode. Desabilitado (`disabled`), qualquer um fica apagado.
 *
 * Os tamanhos são os do desenho: `md` 34px (a régua de toda barra), `sm` 30, `xs` 28 (Copy link
 * dentro do cartão), `lg` 42 (o Approve do painel). O preenchimento lateral do `md`
 * muda com o tom (15 no cheio, 14 no soft, 13 no resto), como no protótipo.
 *
 * Sem `tailwind-merge` no projeto: quem chama só ACRESCENTA classes que não brigam com estas
 * (margem, flex, largura). Altura e lado fora da régua vêm por `fit` (`{ h: 'h-[32px]' }`), que
 * TROCA o da régua em vez de somar — duas alturas na mesma classe, ganha a que o CSS gerou depois.
 */

import Link from 'next/link';
import type { ButtonHTMLAttributes, ComponentProps } from 'react';

export type PillTone = 'filled' | 'paper' | 'paperMuted' | 'paperDanger' | 'paperOff' | 'soft' | 'quiet' | 'danger' | 'inert' | 'raised' | 'outlineBrand' | 'outlineCaution' | 'outlineDanger' | 'mutedDanger';
export type PillSize = 'lg' | 'md' | 'sm' | 'xs';

const BASE = 'inline-flex shrink-0 cursor-pointer select-none items-center justify-center whitespace-nowrap rounded-full no-underline transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:cursor-default disabled:opacity-40';

const TONE: Readonly<Record<PillTone, string>> = {
  filled: 'bg-brand font-semibold text-on-brand hover:bg-brand-strong',
  // O secundário (16/10/2026, o padrão do Planner): fundo próprio e texto roxo, para se ver onde clicar.
  paper: 'bg-raised font-semibold text-brand-text hover:bg-brand-soft',
  paperMuted: 'bg-raised text-fg-secondary hover:bg-brand-soft hover:text-brand-text',
  paperDanger: 'bg-destructive-soft font-semibold text-destructive hover:bg-destructive-solid hover:text-on-solid',
  paperOff: 'cursor-default bg-raised font-semibold text-brand-text opacity-40',
  soft: 'bg-brand-soft font-semibold text-brand-text',
  quiet: 'text-fg-secondary hover:bg-ink-hover',
  danger: 'text-destructive hover:bg-destructive-soft',
  inert: 'cursor-default bg-raised font-semibold text-fg-muted',
  raised: 'bg-raised text-fg',
  // Com borda e cor (14/10/2026, as ações da linha na lista de jobs): retomar, pausar e apagar.
  outlineBrand: 'border border-brand bg-brand-soft font-semibold text-brand-text hover:bg-brand hover:text-on-brand',
  outlineCaution: 'border border-caution bg-caution-soft font-semibold text-caution hover:bg-caution-solid hover:text-on-caution',
  outlineDanger: 'border border-destructive bg-destructive-soft font-semibold text-destructive hover:bg-destructive-solid hover:text-on-solid',
  // O apagar que não chama atenção (21/10/2026, o "Delete" da lista de jobs): cinza, vermelho só no hover.
  mutedDanger: 'bg-raised font-semibold text-fg-tertiary hover:bg-destructive-soft hover:text-destructive',
};

interface Metrics {
  readonly h: string;
  readonly px: string;
  readonly rest: string;
}

const SIZE: Readonly<Record<PillSize, Metrics>> = {
  lg: { h: 'h-[42px]', px: 'px-[18px]', rest: 'gap-[8px] fs-13' },
  md: { h: 'h-[34px]', px: '', rest: 'gap-[7px] fs-12' },
  sm: { h: 'h-[30px]', px: 'px-[12px]', rest: 'gap-[6px] fs-11.5' },
  xs: { h: 'h-[28px]', px: 'px-[11px]', rest: 'gap-[6px] fs-11 font-semibold' },
};

const MD_PAD: Readonly<Record<PillTone, string>> = {
  filled: 'px-[15px]',
  soft: 'px-[14px]',
  paper: 'px-[13px]',
  paperMuted: 'px-[13px]',
  paperDanger: 'px-[13px]',
  paperOff: 'px-[13px]',
  quiet: 'px-[13px]',
  danger: 'px-[13px]',
  inert: 'px-[15px]',
  raised: 'px-[13px]',
  outlineBrand: 'px-[13px]',
  outlineCaution: 'px-[13px]',
  outlineDanger: 'px-[13px]',
  mutedDanger: 'px-[13px]',
};

/** Altura e lado fora da régua (o Create project de 32px, o Create link de lado 16). */
export interface PillFit {
  readonly h?: string;
  readonly px?: string;
}

/** As classes da pílula, para o que não é `<button>` nem `<Link>` (o gatilho de um menu). */
export function pill(tone: PillTone = 'paper', size: PillSize = 'md', fit: PillFit = {}): string {
  const metrics = SIZE[size];
  const px = fit.px ?? (size === 'md' ? MD_PAD[tone] : metrics.px);
  return `${BASE} ${TONE[tone]} ${fit.h ?? metrics.h} ${px} ${metrics.rest}`;
}

const join = (base: string, extra: string | undefined): string => (extra === undefined || extra === '' ? base : `${base} ${extra}`);

export interface PillButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly tone?: PillTone;
  readonly size?: PillSize;
  readonly fit?: PillFit;
}

export function PillButton({ tone, size, fit, className, type, ...rest }: PillButtonProps) {
  return <button {...rest} className={join(pill(tone, size, fit), className)} type={type === 'submit' ? 'submit' : 'button'} />;
}

export type PillLinkProps = ComponentProps<typeof Link> & { readonly tone?: PillTone; readonly size?: PillSize; readonly fit?: PillFit };

export function PillLink({ tone, size, fit, className, ...rest }: PillLinkProps) {
  return <Link {...rest} className={join(pill(tone, size, fit), className)} />;
}

/** O botão redondo só de ícone (Show sidebar, apagar): o secundário (`elevado`, ícone roxo), do tamanho pedido. */
export function roundButton(px: 32 | 34 | 28 | 24 = 34, tone: 'paper' | 'quiet' = 'paper'): string {
  const size = { 24: 'size-[24px]', 28: 'size-[28px]', 32: 'size-[32px]', 34: 'size-[34px]' }[px];
  return `${BASE} ${size} ${tone === 'paper' ? 'bg-raised text-brand-text hover:bg-brand-soft' : 'text-fg-tertiary hover:bg-ink-hover'}`;
}
