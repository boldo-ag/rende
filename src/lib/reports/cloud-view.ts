/**
 * O QUE A TELA DO CUSTO DA NUVEM ESCREVE (`src/components/reports/cloud-report.tsx`): os números formatados,
 * o nome e a cor de cada veredito e a geometria do gráfico por dia. Aqui, e não no componente, pela regra da
 * camada (a tela só desenha). Puro.
 */

import type { CloudReport, Verdict } from './cloud';

const USD = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const USD0 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const BRL0 = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });
const BRL2 = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const INT = new Intl.NumberFormat('en-US');
const ONE = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** `US$ 1.25`; com `whole`, `US$ 640` a partir de 100. */
export function usd(value: number, whole = false): string {
  return `US$ ${whole && value >= 100 ? USD0.format(value) : USD.format(value)}`;
}

export const whole = (value: number): string => USD0.format(value);
export const brl = (value: number): string => `R$ ${BRL0.format(value)}`;
export const brl2 = (value: number): string => `R$ ${BRL2.format(value)}`;
export const int = (value: number): string => INT.format(value);
export const one = (value: number): string => ONE.format(value);
export const pct = (value: number): string => `${Math.round(value * 100)}%`;
export const hours = (value: number): string => (value < 0.05 ? '< 0.1 h' : `${ONE.format(value)} h`);

/** Abaixo disso de tempo renderizando, o número fica em laranja. */
export const LOW_USE = 0.6;

export const VERDICT: Readonly<Record<Verdict, { readonly label: string; readonly tone: 'neutral' | 'brand' | 'positive' | 'caution' | 'destructive' }>> = {
  best: { label: 'Best in the cloud', tone: 'positive' },
  good: { label: 'Good', tone: 'brand' },
  ok: { label: 'OK', tone: 'neutral' },
  expensive: { label: 'Expensive', tone: 'destructive' },
  unmeasured: { label: 'Speed not measured', tone: 'neutral' },
  few: { label: 'Too little data', tone: 'neutral' },
  never: { label: 'Never rendered', tone: 'caution' },
};

export interface ChartPoint {
  readonly day: string;
  readonly costUsd: number;
  readonly x: number;
  readonly y: number;
  /** O dia do mês. */
  readonly label: number;
  readonly peak: boolean;
  /** O número em cima do ponto (vazio no dia sem gasto). */
  readonly value: string;
  /** O dia aparece embaixo (com muitos dias, um sim, um não). */
  readonly showDay: boolean;
}

export interface DailyChart {
  readonly points: readonly ChartPoint[];
  readonly line: string;
  readonly area: string;
  readonly ticks: readonly { readonly value: number; readonly y: number }[];
  readonly left: number;
  readonly right: number;
  readonly summary: string;
}

const NICE_STEPS = [5, 10, 25, 50, 100, 250, 500, 1000];

/** O gráfico por dia num `viewBox` de 1200 × 250: a escala de 50 em 50, a área, a linha e o pico. */
export function dailyChart(daily: CloudReport['daily']): DailyChart {
  const left = 44;
  const right = 1190;
  const top = 26;
  const bottom = 210;
  const max = Math.max(1, ...daily.map((day) => day.costUsd));
  // 4 faixas de um passo redondo (5, 10, 25, 50, 100…), para o eixo ler 0, 50, 100, 150, 200.
  const tick = NICE_STEPS.find((candidate) => candidate * 4 >= max) ?? Math.ceil(max / 4 / 100) * 100;
  const scale = tick * 4;
  const step = daily.length <= 1 ? 0 : (right - left) / (daily.length - 1);
  const peakValue = Math.max(0, ...daily.map((day) => day.costUsd));
  const peakIndex = peakValue === 0 ? -1 : daily.findIndex((day) => day.costUsd === peakValue);
  const every = daily.length > 20 ? 2 : 1;
  const points = daily.map((day, index): ChartPoint => {
    const peak = index === peakIndex;
    return {
      ...day,
      x: left + index * step,
      y: bottom - (day.costUsd / scale) * (bottom - top),
      label: Number(day.day.slice(8)),
      peak,
      value: day.costUsd === 0 ? '' : peak ? usd(day.costUsd, true) : USD0.format(day.costUsd),
      showDay: index % every === 0 || index === daily.length - 1,
    };
  });
  const line = points.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(' ');
  const area = points.length === 0 ? '' : `M${left},${bottom} L${points.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(' L')} L${(points.at(-1)?.x ?? right).toFixed(1)},${bottom} Z`;
  const peak = points[peakIndex];
  return {
    points,
    line,
    area,
    ticks: [0, 1, 2, 3, 4].map((index) => ({ value: tick * index, y: bottom - (index / 4) * (bottom - top) })),
    left,
    right,
    summary: peak === undefined ? 'No cloud spend this month.' : `Cloud spend per day. Peak of ${usd(peak.costUsd)} on day ${peak.label}.`,
  };
}
