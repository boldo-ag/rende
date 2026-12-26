/**
 * A trava de versão do app desktop (16/10/2026, a de outro app nosso). Toda request do app chega com
 * `X-Rende-Client: desktop/<versão>`; quando a versão é menor que `RENDE_DESKTOP_MIN_VERSION`, o proxy
 * responde 426 com `{ minVersion, downloadUrl }` e o app mostra a tela de atualização — em vez de um
 * endpoint que mudou devolver erro mudo para um app de três semanas atrás.
 *
 * Só `kind === 'desktop'` é travado: `web` e `unknown` (curl, o agente) passam. Puro e sem Node: roda no proxy.
 */

import { parseClientHeader } from '@/lib/client/desktop-bridge';

/** `a < b` em semver simples (`x.y.z`, com sufixo ignorado). */
export function isOlderVersion(a: string, b: string): boolean {
  const parse = (v: string): number[] => (v.split('-')[0] ?? '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i += 1) {
    const left = x[i] ?? 0;
    const right = y[i] ?? 0;
    if (left !== right) return left < right;
  }
  return false;
}

export interface UpgradeRequired {
  readonly status: 426;
  readonly body: {
    readonly error: {
      readonly code: 'UPGRADE_REQUIRED';
      readonly message: string;
      readonly hint: string;
      readonly details: { readonly minVersion: string; readonly downloadUrl: string };
    };
  };
}

export function desktopGate(clientHeader: string | null | undefined, minVersion: string | undefined, downloadUrl: string): UpgradeRequired | null {
  if (minVersion === undefined || minVersion === '') return null;
  const client = parseClientHeader(clientHeader);
  if (client.kind !== 'desktop' || client.version === null) return null;
  if (!isOlderVersion(client.version, minVersion)) return null;
  return {
    status: 426,
    body: {
      error: {
        code: 'UPGRADE_REQUIRED',
        message: 'This version of the Rende app is too old.',
        hint: 'Download the latest version and open it again.',
        details: { minVersion, downloadUrl },
      },
    },
  };
}
