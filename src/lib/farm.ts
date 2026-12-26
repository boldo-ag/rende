/**
 * O QUE ESTA INSTALAÇÃO DO RENDE TEM (22/12/2026, etapa 8a de notas internas) — o ambiente, e o nome
 * que o Setup guardou.
 *
 * O Rende nasceu dentro de uma empresa só. Aqui mora o que muda de uma empresa para outra, para nenhuma tela perguntar por
 * "Acme": o nome da empresa e as peças que se ligam no `.env`.
 *
 *   RENDE_COMPANY           o nome da empresa nas telas (`Acme`). Sem ele, vale o que o Setup guardou no banco (etapa 8b,
 *                           `loadCompany`); sem nenhum dos dois, as frases não citam empresa.
 *   RENDE_RENTALS=on        a locação (marco 7): máquinas alugadas de pessoas, job pessoal, "To pay". Desligada, todo
 *                           job é da empresa e nada disso aparece.
 *   RENDE_UPSCALE=on        o upscale (marco 10) com o Remacri, cuja licença proíbe uso comercial sem autorização dos autores
 *                           (23/12/2026, etapa 9c). Desligado, ele não aparece e o servidor recusa.
 *   DRIVE_ROOT_FOLDER_ID    a entrega no Google Drive (com as chaves do worker, `src/lib/delivery/config.ts`). Sem ela,
 *                           o job pronto se baixa pelo painel.
 *   RENDE_RELEASES_LOCAL_DIR  o app desktop publicado neste servidor. Só com a Conta: o login dele é o dela, e o
 *                           `compose.caddy.yml` põe a pasta em todo servidor.
 */

import type { Db } from '@/lib/db/types';

export interface Farm {
  readonly company: string | null;
  readonly rentals: boolean;
  readonly upscale: boolean;
  readonly drive: boolean;
  readonly desktop: boolean;
}

type Env = Readonly<Record<string, string | undefined>>;

const has = (value: string | undefined): boolean => value !== undefined && value.trim() !== '';

/** O nome que o Setup guardou, lido do banco uma vez por processo. `undefined`: ainda não foi lido. */
const shared = globalThis as unknown as { rendeCompany?: string | null };

export function rememberCompany(name: string | null): void {
  shared.rendeCompany = name;
}

/** Lê o nome do banco, se o `.env` não o diz e ninguém o leu ainda. Quem monta um `Ctx` de gente chama. */
export async function loadCompany(db: Db): Promise<void> {
  if (has(process.env['RENDE_COMPANY']) || shared.rendeCompany !== undefined) return;
  const row = await db.farmSettings.findUnique({ where: { id: 'farm' }, select: { company: true } });
  // Sem a linha, o Setup ainda não passou: pergunta de novo na próxima.
  if (row !== null) rememberCompany(row.company);
}

export function farmOf(env: Env = process.env): Farm {
  const company = env['RENDE_COMPANY']?.trim() || (env === process.env ? (shared.rendeCompany ?? '') : '');
  return {
    company: company === '' ? null : company.slice(0, 60),
    rentals: env['RENDE_RENTALS']?.trim().toLowerCase() === 'on',
    upscale: env['RENDE_UPSCALE']?.trim().toLowerCase() === 'on',
    drive: has(env['DRIVE_ROOT_FOLDER_ID']),
    desktop: has(env['RENDE_RELEASES_LOCAL_DIR']) && has(env['CONTA_ISSUER']),
  };
}

/** O nome numa frase: `Acme`, ou `the company`. */
export function companyName(farm: Pick<Farm, 'company'>): string {
  return farm.company ?? 'the company';
}

/** O nome no começo de uma frase: `Acme`, ou `The company`. */
export function companyFirst(farm: Pick<Farm, 'company'>): string {
  return farm.company ?? 'The company';
}

/** O nome num rótulo (uma coluna, um botão): `Acme`, ou `Company`. */
export function companyLabel(farm: Pick<Farm, 'company'>): string {
  return farm.company ?? 'Company';
}

/** `Rende is the Acme render farm.` */
export function farmLine(farm: Pick<Farm, 'company'>): string {
  return farm.company === null ? 'Rende is a render farm.' : `Rende is the ${farm.company} render farm.`;
}
