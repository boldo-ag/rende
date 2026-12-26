/**
 * Um id novo, no jeito dos que o Prisma gera (`@default(cuid())`): minúsculas e dígitos, começando
 * por `c`, crescente no tempo. Existe para o ENVIO da cena (`src/lib/uploads/scene-upload.ts`): o id
 * do job tem que existir ANTES do job, porque ele está na chave da cena no R2
 * (`cenas/<id do job>/<arquivo>`), e o job só nasce no fim do upload.
 */

import { randomBytes } from 'node:crypto';

export function newId(now: Date = new Date()): string {
  const time = now.getTime().toString(36).padStart(9, '0');
  const random = BigInt(`0x${randomBytes(10).toString('hex')}`).toString(36).padStart(16, '0').slice(-16);
  return `c${time}${random}`;
}
