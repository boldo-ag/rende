/**
 * O TOKEN DA MÁQUINA — cunhar, guardar e ler do cabeçalho (o desenho do PAT de outro app nosso,
 * `src/lib/auth/api-token.ts` de lá).
 *
 * O formato é `rende_m_` + 32 bytes de `randomBytes` em base64url: 256 bits de entropia de
 * verdade. Por isso SHA-256 basta (não é senha escolhida por gente, não há dicionário), e é a
 * mesma prática do GitHub e do Stripe. O prefixo é o que faz um scanner de segredo reconhecer o
 * token colado por engano num commit ou num chat.
 *
 * O valor aparece UMA VEZ, na hora de criar (`issueMachineToken`). O banco guarda o hash e um
 * `prefix` curto, para a tela reconhecer qual é qual sem mostrar o resto. Nenhuma função daqui
 * escreve o token em log.
 */

import { createHash, randomBytes } from 'node:crypto';

import { MACHINE_TOKEN_PATTERN, MACHINE_TOKEN_PREFIX } from './protocol';

/** Quantos caracteres do começo ficam guardados para a tela (`rende_m_AbCd`). */
const SHOWN_PREFIX = MACHINE_TOKEN_PREFIX.length + 4;

export interface MintedMachineToken {
  /** O token cru. Só existe aqui e na tela que o mostra uma vez. */
  readonly token: string;
  readonly hash: string;
  readonly prefix: string;
}

/** O que vai para a coluna `hash`: SHA-256 em hex. Nunca o token cru. */
export function hashMachineToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function mintMachineToken(): MintedMachineToken {
  const token = `${MACHINE_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
  return { token, hash: hashMachineToken(token), prefix: token.slice(0, SHOWN_PREFIX) };
}

/** Tem a forma de um token de máquina? (Não diz se ele vale: isso é o banco.) */
export function isMachineTokenShape(value: string): boolean {
  return MACHINE_TOKEN_PATTERN.test(value);
}

/**
 * O token de `Authorization: Bearer …`, ou `null`. O esquema é lido sem caixa (`bearer` vale,
 * como manda a RFC 6750); espaço sobrando nas pontas não conta.
 */
export function bearerToken(header: string | null | undefined): string | null {
  if (header === null || header === undefined) return null;
  const match = /^\s*Bearer\s+(\S+)\s*$/iu.exec(header);
  return match?.[1] ?? null;
}
