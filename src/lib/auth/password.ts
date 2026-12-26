/**
 * A SENHA GUARDADA (etapa 8b) — `scrypt`, que vem no Node: lento e guloso de memória de propósito, para quem roubar o
 * banco não testar bilhões por segundo. O texto leva os parâmetros (`scrypt$15$8$3$<sal>$<hash>`): subir o custo um dia
 * não invalida as senhas de antes. N = 2^15, r = 8, p = 3 é uma das receitas da OWASP, com 32 MB por conta.
 */

import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

const COST = { log2N: 15, r: 8, p: 3 } as const;
const KEY_BYTES = 32;

function derive(password: string, salt: Buffer, log2N: number, r: number, p: number): Promise<Buffer> {
  const N = 2 ** log2N;
  return new Promise((resolve, reject) => {
    // A mesma senha digitada no Mac e no Windows pode vir com o acento escrito de dois jeitos: o NFKC junta os dois.
    scrypt(password.normalize('NFKC'), salt, KEY_BYTES, { N, r, p, maxmem: 256 * N * r }, (error, key) => (error === null ? resolve(key) : reject(error)));
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, COST.log2N, COST.r, COST.p);
  return ['scrypt', COST.log2N, COST.r, COST.p, salt.toString('base64url'), key.toString('base64url')].join('$');
}

/** Uma senha que ninguém tem: a conta de quem não existe demora o mesmo que a de quem existe. */
const NOBODY = ['scrypt', COST.log2N, COST.r, COST.p, Buffer.alloc(16).toString('base64url'), Buffer.alloc(KEY_BYTES).toString('base64url')].join('$');

/** A senha bate com o guardado? `null` (não há senha) faz a mesma conta e responde que não. */
export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  const [scheme, log2N, r, p, salt, hash] = (stored ?? NOBODY).split('$');
  if (scheme !== 'scrypt' || salt === undefined || hash === undefined) return false;
  const expected = Buffer.from(hash, 'base64url');
  const key = await derive(password, Buffer.from(salt, 'base64url'), Number(log2N), Number(r), Number(p));
  return key.length === expected.length && timingSafeEqual(key, expected) && stored !== null;
}
