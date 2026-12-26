/**
 * O bucket do PROCESSO — o par de `src/lib/db/client.ts` (copiado de outro app nosso,
 * `src/lib/storage/server.ts`, 13/10/2026).
 *
 * Criado uma vez, na primeira vez que alguém pede. Sem as variáveis `S3_*` ele devolve `undefined`
 * em vez de derrubar o painel: o Rende sobe e navega sem bucket, e quem precisa dele recebe a frase
 * do que falta — o "New job" mostra "Uploads are not configured", e o agente roda sem subir as saídas.
 *
 * A diferença de outro app nosso: a FALTA não fica guardada. O `next dev` relê o `.env` sem reiniciar o
 * processo, e um bucket que faltava na primeira tela tem que aparecer na segunda; ler cinco
 * variáveis por pedido não custa nada. O aviso sai uma vez só.
 *
 * Só a borda (`request-ctx`, `agent/request`, o worker) chama isto. A regra recebe pelo `Ctx`.
 */

import { backupStorageConfigFromEnv, createS3Storage, storageConfigFromEnv, type Storage } from './s3';

const globalForStorage = globalThis as unknown as { rendeStorage?: Storage; rendeStorageWarned?: boolean };

export function serverStorage(): Storage | undefined {
  if (globalForStorage.rendeStorage !== undefined) return globalForStorage.rendeStorage;
  try {
    globalForStorage.rendeStorage = createS3Storage(storageConfigFromEnv());
    return globalForStorage.rendeStorage;
  } catch (error) {
    if (globalForStorage.rendeStorageWarned !== true) {
      globalForStorage.rendeStorageWarned = true;
      console.warn('[storage] R2 bucket not configured:', error instanceof Error ? error.message : error);
    }
    return undefined;
  }
}

/** O bucket do backup do banco: o de fora (`BACKUP_S3_*`, etapa 9b), ou o da farm. Só o worker usa. */
export function backupStorage(): Storage | undefined {
  if ((process.env['BACKUP_S3_BUCKET'] ?? '').trim() === '') return serverStorage();
  return createS3Storage(backupStorageConfigFromEnv());
}
