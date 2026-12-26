/**
 * A ENTREGA NO DRIVE, do lado do processo (0.9.0): laços ao lado do laço da fila, cada um levando uma
 * entrega até o fim (`deliverNext`, `src/lib/delivery/deliver.ts`) e, sem nada na fila, olhando de
 * novo a cada 10 s. Desde 20/11/2026 são 3 laços (`DRIVE_PARALLEL`): cada upload fica em ~7 MB/s, e
 * um zip grande não segura mais a fila inteira. O `claim` com `SKIP LOCKED` dá uma entrega a cada um.
 *
 * A CONTA é relida a cada volta (`loadDriveConfig`): trocar o `token.json` na VPS vale sem reiniciar
 * o worker. Sem as três variáveis (ou sem os arquivos), a entrega fica desligada — o log diz por quê
 * uma vez (e de novo só quando o motivo mudar), e os pedidos esperam na fila. O cliente do Drive
 * (com o token de acesso na memória) é o mesmo enquanto a conta não muda.
 *
 * O LOG: cada entrega (o job, o caminho no Drive, o tamanho, quanto levou, se retomou) e o TOTAL DO
 * DIA (UTC) que subiu para o Drive — a conta aceita 750 GB por dia; passando de 80%, o aviso é `warn`.
 * Nada de token nem de sessão de upload no log.
 *
 * PARAR: o SIGTERM aborta a entrega em curso (o pedaço em voo inclusive); ela volta para a fila sem
 * gastar tentativa, com o ponto de retomada do último pedaço confirmado.
 */

import { createHash } from 'node:crypto';

import { deliveryLanesFrom, loadDriveConfig } from '@/lib/delivery/config';
import { deliverNext } from '@/lib/delivery/deliver';
import { DriveClient } from '@/lib/delivery/drive';
import { DRIVE_DAILY_LIMIT_BYTES, formatBytes } from '@/lib/delivery/state';
import { driveBytesOn } from '@/lib/delivery/store';
import type { Db } from '@/lib/db/types';
import { serverStorage } from '@/lib/storage/server';

type Log = (level: 'info' | 'warn' | 'error', msg: string, extra?: Record<string, unknown>) => void;

/** Sem entrega na fila, olha de novo em 10 s (`DELIVERY_POLL_MS` troca, só para teste). */
const POLL_MS = Number(process.env['DELIVERY_POLL_MS'] ?? 10_000);
/** Desligada (sem a conta ou sem o bucket): relê a configuração a cada minuto. */
const OFF_RECHECK_MS = 60_000;

export interface DeliveryLoop {
  stop(): Promise<void>;
}

export function startDeliveryLoop(input: { readonly db: Db; readonly workerId: string; readonly log: Log }): DeliveryLoop {
  const { db, workerId, log } = input;
  const controller = new AbortController();
  let stopping = false;
  const wakers = new Set<() => void>();
  let offReason: string | null = null;
  let announced = false;
  let client: { readonly key: string; readonly drive: DriveClient } | null = null;

  const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const wake = (): void => {
        clearTimeout(timer);
        wakers.delete(wake);
        resolve();
      };
      const timer = setTimeout(wake, ms);
      wakers.add(wake);
    });

  const off = (reason: string): void => {
    if (offReason !== reason) log('warn', `Drive delivery is off: ${reason}`);
    offReason = reason;
    announced = false;
  };

  async function logToday(): Promise<void> {
    const bytes = await driveBytesOn(db, new Date());
    const share = bytes / DRIVE_DAILY_LIMIT_BYTES;
    log(share >= 0.8 ? 'warn' : 'info', 'Drive uploads today (UTC)', { bytes, total: formatBytes(bytes), limit: '750 GB', percent: Math.round(share * 1000) / 10 });
  }

  const { lanes, warning } = deliveryLanesFrom(process.env['DRIVE_PARALLEL']);
  if (warning !== null) log('warn', warning);

  async function loop(lane: number): Promise<void> {
    while (!stopping) {
      const config = loadDriveConfig();
      if (!config.on) {
        off(config.reason);
        await sleep(OFF_RECHECK_MS);
        continue;
      }
      const storage = serverStorage();
      if (storage === undefined) {
        off('the R2 bucket (S3_*) is not set, and the zip is made from it');
        await sleep(OFF_RECHECK_MS);
        continue;
      }
      const { settings } = config;
      if (!announced) {
        log('info', 'Drive delivery is on', { rootFolderId: settings.rootFolderId, chunkMb: settings.chunkBytes / (1024 * 1024), parallel: lanes, api: settings.account.apiUrl });
        announced = true;
        offReason = null;
      }
      // O mesmo cliente (e o token de acesso dele) enquanto a conta não muda; o segredo só entra no hash.
      const key = createHash('sha256').update(`${settings.account.clientId}\n${settings.account.refreshToken}\n${settings.account.apiUrl}`).digest('hex');
      if (client?.key !== key) client = { key, drive: new DriveClient(settings.account, { signal: controller.signal }) };

      try {
        const outcome = await deliverNext({ db, storage, drive: client.drive, rootFolderId: settings.rootFolderId, chunkBytes: settings.chunkBytes, workerId, log, signal: controller.signal });
        if (outcome.kind === 'idle') {
          await sleep(POLL_MS);
          continue;
        }
        if (outcome.kind === 'delivered') {
          log('info', 'delivered to Drive', {
            job: outcome.jobNumber,
            lane,
            zip: outcome.zip.zipName,
            files: outcome.zip.files,
            bytes: outcome.zip.bytes,
            size: formatBytes(outcome.zip.bytes),
            seconds: Math.round(outcome.seconds * 10) / 10,
            mbPerSecond: outcome.seconds > 0 ? Math.round(outcome.zip.bytes / 1e6 / outcome.seconds * 10) / 10 : null,
            resumedFrom: outcome.resumedFrom,
            interruptions: outcome.interruptions,
            ...(outcome.status === 'PENDING' ? { again: 'asked again during the delivery; it goes again' } : {}),
          });
        } else {
          const level = outcome.failure === 'stopped' ? 'info' : outcome.plan?.final === true ? 'error' : 'warn';
          log(level, outcome.plan?.final === true ? 'Drive delivery failed for good' : 'Drive delivery failed; it will try again', {
            job: outcome.jobNumber,
            failure: outcome.failure,
            error: outcome.error,
            ...(outcome.plan === null ? {} : { nextAttemptAt: outcome.plan.nextAttemptAt.toISOString(), attempts: outcome.plan.attempts }),
          });
        }
        await logToday().catch(() => undefined);
      } catch (error) {
        // O banco fora do ar: a próxima volta tenta de novo (a entrega presa volta pelo aluguel).
        log('error', 'delivery loop error', { error: error instanceof Error ? error.message : String(error) });
        if (!stopping) await sleep(15_000);
      }
    }
  }

  // Os laços começam espaçados (2 s): sem isso, os três pedem token e procuram a pasta no mesmo instante.
  const running = Promise.all(
    Array.from({ length: lanes }, async (_, lane) => {
      if (lane > 0) await sleep(lane * 2000);
      await loop(lane);
    }),
  );
  return {
    async stop() {
      stopping = true;
      controller.abort();
      for (const wake of [...wakers]) wake();
      await running;
    },
  };
}
