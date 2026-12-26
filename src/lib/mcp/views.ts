/**
 * O QUE AS FERRAMENTAS DO MCP DEVOLVEM (16/10/2026) — as leituras do painel (`src/lib/jobs/read.ts`,
 * `src/lib/machines/read.ts`, `src/lib/cloud/vms.ts`), enxutas para um modelo ler: sem link assinado de
 * imagem, sem classe de cor, só o que responde "como está o job?" e "o que as máquinas estão fazendo?".
 * Puro: o teste chama direto.
 */

import { formatUsd, type CloudModel } from '@/lib/cloud/catalog';
import type { CloudOptions, CloudProgress, CloudSummary } from '@/lib/cloud/vms';
import { farmOf } from '@/lib/farm';
import type { JobDetail, JobRow } from '@/lib/jobs/read';
import type { MachineList } from '@/lib/machines/read';
import type { CloudReport, Verdict } from '@/lib/reports/cloud';

const FINISHED = new Set(['Done', 'Failed', 'Canceled']);

export function isActiveJob(row: Pick<JobRow, 'statusLabel'>): boolean {
  return !FINISHED.has(row.statusLabel);
}

export function jobRowView(row: JobRow) {
  return {
    number: row.number,
    name: row.name,
    owner: row.owner,
    status: row.statusLabel,
    progress: row.progressLabel,
    priority: row.priority,
    working: row.working?.long ?? null,
    submitted: row.submitted,
    deliveredToDrive: row.delivered,
    personal: row.personal,
    ...(row.renderLabel === null ? {} : { readyToRender: row.renderLabel }),
    ...(row.renderWarning === null ? {} : { warning: row.renderWarning }),
  };
}

export function jobDetailView(job: JobDetail) {
  const failed = job.tiles.filter((tile) => tile.tone === 'destructive');
  const rendering = job.tiles.filter((tile) => tile.tone === 'brand');
  return {
    number: job.number,
    name: job.name,
    kind: job.kind,
    owner: job.owner,
    status: job.statusLabel,
    priority: job.priority,
    scene: job.sceneFile,
    take: job.take,
    frames: job.frames,
    frameCount: job.frameCount,
    progress: job.progressLabel,
    tasks: job.tasksSummary,
    renderTime: job.renderTime === null ? null : `${job.renderTime.label}: ${job.renderTime.value}`,
    submitted: job.submitted,
    deadline: job.deadline,
    upscale: job.upscale,
    personal: job.personal,
    makingRoom: job.makingRoom,
    frameTimes: job.framesView.stats === null ? null : { measured: job.framesView.stats.measured, average: job.framesView.stats.average, slowest: job.framesView.stats.slowest },
    renderingNow: rendering.map((tile) => ({ task: tile.label, machine: tile.detail, progress: tile.corner, time: tile.time })),
    failed: failed.map((tile) => ({ task: tile.label, error: tile.tip })),
    sceneCheck:
      job.probe === null
        ? null
        : { resolution: job.probe.resolution, sceneFrames: job.probe.sceneFrames, missingTextures: job.probe.missing, missingInUse: job.probe.missingInUse },
    drive: job.delivery === null ? null : { status: job.delivery.label, detail: job.delivery.detail, folder: job.delivery.folderUrl },
    canDo: {
      pause: job.actions.pause,
      resume: job.actions.resume,
      setPriority: job.actions.priority ? `up to ${job.actions.priorityCeiling}` : false,
      renderAgain: job.actions.again !== null,
    },
    recentActivity: job.events.slice(0, 10).map((event) => `${event.when} · ${event.who}: ${event.message}`),
  };
}

export function machinesView(list: MachineList) {
  return {
    machines: list.rows.map((row) => ({
      name: row.name,
      kind: row.kind,
      status: row.statusLabel,
      doing: row.doing?.label ?? null,
      gpus: row.gpus,
      agent: row.agentVersion,
      // O C4D e o Redshift (13/11/2026): `2026.4 · Redshift 2026.9.0`. Um job nunca mistura duas versões do Redshift.
      cinema4d: row.c4dVersion,
      lastSeen: row.lastSeen,
      takesJobs: row.enabled,
      ...(row.cloud === null ? {} : { cloud: { pricePerHour: row.cloud.rate, cost: row.cloud.costNote, on: row.cloud.live } }),
    })),
    ...(list.cloud === null ? {} : { cloudNow: cloudSummaryView(list.cloud) }),
  };
}

export function cloudSummaryView(summary: CloudSummary) {
  return { machinesOn: summary.machines, perHour: summary.rate, today: summary.today };
}

const TAG_TEXT = { best: 'Best cost per frame', big: 'For scenes over 48 GB of VRAM', slow: 'About 1.8× slower in Redshift' } as const;

function modelView(model: CloudModel) {
  return {
    gpu: model.label,
    vramGB: model.vramGB,
    ...(model.tag === null ? {} : { note: TAG_TEXT[model.tag] }),
    sizes: model.sizes.filter((size) => size.cents !== null).map((size) => ({ gpus: size.gpus, product: size.product, perHour: formatUsd(size.cents ?? 0), available: size.available })),
  };
}

export function cloudOptionsView(options: CloudOptions) {
  return {
    ...(options.unavailable === null ? {} : { unavailable: options.unavailable }),
    provider: options.providers.find((item) => item.name === options.provider)?.label ?? null,
    providers: options.providers.map((item) => item.name),
    machinesOn: options.live,
    limit: options.max,
    suggestedName: options.suggestedName,
    renderers: options.renderers,
    gpus: options.models.map(modelView),
  };
}

export function cloudProgressView(progress: CloudProgress) {
  return {
    name: progress.name,
    status: progress.status,
    gpu: progress.label,
    region: progress.region,
    perHour: progress.rate,
    cost: progress.cost,
    steps: (progress.shutdown ?? progress.steps).map((step) => `${step.state === 'done' ? '✓' : step.state === 'doing' ? '…' : '·'} ${step.label}${step.detail === null ? '' : ` (${step.detail})`}`),
    ready: progress.ready,
    off: progress.off,
    failure: progress.failure,
  };
}

// ─────────────────────────────── O custo da nuvem ───────────────────────────────

const VERDICT_TEXT: Readonly<Record<Verdict, string>> = {
  best: 'best in the cloud',
  good: 'good (within 15% of the best)',
  ok: 'ok (within 40% of the best)',
  expensive: 'expensive (over 40% above the best)',
  unmeasured: 'speed not measured yet',
  few: 'too little data',
  never: 'never rendered',
};

const r2 = (value: number): number => Math.round(value * 100) / 100;
const percent = (value: number): string => `${Math.round(value * 100)}%`;

/** `cloud_costs`: o relatório da nuvem, sem ids, com os números arredondados. */
export function cloudCostsView(report: CloudReport) {
  const row = (vm: CloudReport['vms'][number]) => ({
    machine: vm.name,
    type: vm.label,
    provider: vm.provider,
    turnedOn: vm.startedAt.toISOString(),
    usdPerHour: vm.centsPerHour / 100,
    hoursOn: r2(vm.hours),
    setupMinutes: vm.setupMinutes,
    frames: vm.frames,
    rendering: percent(vm.use),
    costUsd: r2(vm.costUsd),
    jobs: vm.jobs,
    on: vm.on,
  });
  const { rentals } = farmOf();
  return {
    month: report.month.key,
    provider: report.provider,
    // Os reais e a comparação com a torre alugada são da locação (etapa 8a).
    ...(rentals ? { brlPerUsd: report.brlPerUsd } : {}),
    totals: { ...report.totals, rendering: percent(report.totals.use), use: undefined },
    machineTypes: report.types.map((type) => ({
      type: type.label,
      provider: type.provider,
      vms: type.vms,
      hoursOn: r2(type.hours),
      spentUsd: r2(type.costUsd),
      frames: type.frames,
      renderGpuHours: r2(type.renderGpuHours),
      rendering: percent(type.use),
      speedPerGpuVsRtx6000Ada: type.speed,
      speedMeasuredOnJobs: type.speedJobs,
      realCostPerGpuHourUsd: type.realCostUsd === null ? null : r2(type.realCostUsd),
      verdict: VERDICT_TEXT[type.verdict],
    })),
    ...(!rentals ? {} : {
    rentedTower: {
      brlPerGpuHour: report.tower.rateBrl,
      rateFromALessor: report.tower.fromLessor,
      speedPerGpuVsRtx6000Ada: report.tower.speed,
      realCostPerGpuHourUsd: report.tower.realCostUsd,
    },
    cloudVsTowers: {
      towerWholeMonthBrl: report.compare.towerMonthBrl,
      monthInRentedTowers: report.compare.towers,
      sameWorkOnRentedTowersBrl: report.compare.sameWorkBrl,
      savingsBrl: report.compare.savingsBrl,
      breakEvenCloudGpuHoursPerMonth: report.compare.breakEvenGpuHours,
    },
    }),
    dailyUsd: report.daily.filter((day) => day.costUsd > 0),
    runningNow: report.running.map(row),
    vms: report.vms.map(row),
  };
}
