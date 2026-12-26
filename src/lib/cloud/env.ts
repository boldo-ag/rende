/**
 * AS NUVENS QUE O RENDE USA, pelo `.env`: a Massed (`MASSED_API_KEY`) e a Shadeform (`SHADEFORM_API_KEY`).
 * Até 30/10/2026 era uma só (a Shadeform tinha a preferência); agora as duas valem juntas, e o admin escolhe
 * no "Add machine". Sem nenhuma chave, nada (a tela diz que a nuvem não está ligada).
 */

import { massedFromEnv } from './massed';
import type { CloudProvider, CloudProviderName, CloudSet } from './provider';
import { shadeformFromEnv } from './shadeform';

export function cloudsFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): CloudSet {
  const clouds: Partial<Record<CloudProviderName, CloudProvider>> = {};
  const massed = massedFromEnv(env);
  if (massed !== undefined) clouds.massed = massed;
  const shadeform = shadeformFromEnv(env);
  if (shadeform !== undefined) clouds.shadeform = shadeform;
  return clouds;
}
