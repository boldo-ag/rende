/**
 * A PONTE PARA O APP DESKTOP (16/10/2026) — copiada de outro app nosso (`src/lib/client/desktop-bridge.ts` de lá),
 * sem a parte do app da casa, que voltou em 23/10/2026 (`LITE_CLIENT_ID`, abaixo).
 *
 * A REGRA QUE ESTE ARQUIVO EXISTE PARA IMPOR: nenhum componente contém `if (isElectron)`. A checagem de
 * plataforma acontece uma vez, aqui dentro. O componente chama `desktop.notify(...)` e pronto; se houver
 * casca nativa ela atende, senão o fallback web atende.
 *
 * Ele é client-side, mas não importa React nem Next: só `window`, guardado por `typeof window ===
 * 'undefined'` para sobreviver ao SSR. O app importa daqui também (o esbuild aponta `@/`
 * para o `src/` do site): por isso é puro.
 *
 * Os textos que chegam à pessoa (título e corpo do aviso) são argumento de quem chama, em inglês.
 */

// ───────────────────────── Constantes ─────────────────────────

/** O deep link: `rende://jobs/25` abre o job 25 no app; `rende://auth/callback?…` fecha o login. */
export const DESKTOP_URL_SCHEME = 'rende';
export const DESKTOP_URL_PREFIX = `${DESKTOP_URL_SCHEME}://`;

/**
 * O cabeçalho que o app manda em TODA request (`desktop/0.1.0;mac`). Com ele, o servidor responde 426 a um
 * app velho demais (`RENDE_DESKTOP_MIN_VERSION`) e o layout marca o `<html>` (`data-client`, `data-platform`).
 */
export const CLIENT_HEADER = 'X-Rende-Client';

/** O valor do cabeçalho quando não há casca nativa. */
export const WEB_CLIENT_ID = 'web';

/**
 * O APP DA CASA (23/10/2026). O app da empresa tem o Rende dentro, numa
 * view, e carimba `X-Rende-Client: lite/<versão do app da casa>` em toda request desta origem. Não é a casca: sem a ponte,
 * sem a faixa dos semáforos e sem a trava de versão (o 426 é do contrato da ponte, que o app da casa não usa). O servidor
 * marca o `<html>` com `data-client="lite"`, e o CSS e o tema fazem o resto: sem a marca (o app da casa já é a empresa), sem
 * o seletor de tema (o Rende segue o tema do app da casa, que é o do sistema) e sem o que é só do navegador.
 */
export const LITE_CLIENT_ID = 'lite';

/** O nome da global exposta pelo `contextBridge` do preload. */
export const DESKTOP_GLOBAL = 'rendeDesktop';

// ─────────────────────────── O contrato nativo ───────────────────────────

export interface NotifyOptions {
  /** Em inglês. */
  readonly title: string;
  readonly body?: string;
  /** A rota do Rende que o clique abre: `/jobs/25`. */
  readonly route?: string;
  /** Avisos com a mesma tag se substituem em vez de empilhar. */
  readonly tag?: string;
  /** `true` mantém o aviso até a pessoa interagir (só no desktop). */
  readonly persistent?: boolean;
}

/**
 * A API que o preload do Electron expõe. ESTA INTERFACE É O CONTRATO ENTRE O SITE E O APP: mudar um
 * método aqui exige mudar o preload, e um app velho rodando contra um site
 * novo é o caso que o 426 cobre.
 */
export interface DesktopApi {
  /** A versão do app, semver. */
  readonly version: string;
  notify(options: NotifyOptions): Promise<void>;
  setBadge(count: number): Promise<void>;
  openWindow(route: string): Promise<void>;
  onDeepLink(callback: (route: string) => void): () => void;
}

declare global {
  interface Window {
    /** Injetada pelo `contextBridge` do preload. Ausente no navegador. */
    readonly rendeDesktop?: DesktopApi;
  }
}

function nativeApi(): DesktopApi | undefined {
  if (typeof window === 'undefined') return undefined;
  return window.rendeDesktop;
}

/** O que aconteceu numa ação da ponte. Nunca para bifurcar por plataforma no componente. */
export type BridgeResult = 'native' | 'web' | 'denied' | 'unsupported';

// ─────────────────────────── A ponte ───────────────────────────

export const desktop = {
  /** Há casca nativa? Só para mostrar o que não existe no navegador; nunca para escolher implementação. */
  available(): boolean {
    return nativeApi() !== undefined;
  },

  /** A versão do app, ou `null` no navegador. */
  version(): string | null {
    return nativeApi()?.version ?? null;
  },

  /** Avisa. Nativo com o app; senão a Notification do navegador, só com a permissão já dada. */
  async notify(options: NotifyOptions): Promise<BridgeResult> {
    const native = nativeApi();
    if (native !== undefined) {
      await native.notify(options);
      return 'native';
    }
    if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
    if (Notification.permission !== 'granted') return 'denied';
    const notification = new Notification(options.title, {
      ...(options.body === undefined ? {} : { body: options.body }),
      ...(options.tag === undefined ? {} : { tag: options.tag }),
      requireInteraction: options.persistent ?? false,
    });
    const route = options.route;
    if (route !== undefined) {
      notification.onclick = (): void => {
        window.focus();
        window.location.assign(route);
      };
    }
    return 'web';
  },

  /** O número no ícone. No navegador, a Badging API ou o `(3)` no título da aba. `0` limpa. */
  async setBadge(count: number): Promise<BridgeResult> {
    const safe = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
    const native = nativeApi();
    if (native !== undefined) {
      await native.setBadge(safe);
      return 'native';
    }
    if (typeof window === 'undefined') return 'unsupported';
    const badging = navigator as Navigator & { setAppBadge?: (count?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    if (typeof badging.setAppBadge === 'function') {
      await (safe === 0 ? badging.clearAppBadge?.() : badging.setAppBadge(safe));
      return 'web';
    }
    applyTitleBadge(safe);
    return 'web';
  },

  /** Abre uma rota: no app, na janela dele; no navegador, uma aba. */
  async openWindow(route: string): Promise<BridgeResult> {
    const native = nativeApi();
    if (native !== undefined) {
      await native.openWindow(route);
      return 'native';
    }
    if (typeof window === 'undefined') return 'unsupported';
    window.open(route, '_blank', 'noopener,noreferrer');
    return 'web';
  },

  /** Escuta os `rende://`. No navegador, um cancelamento vazio: lá o link chega como navegação normal. */
  onDeepLink(callback: (route: string) => void): () => void {
    return nativeApi()?.onDeepLink(callback) ?? ((): void => undefined);
  },
} as const;

const TITLE_BADGE_PATTERN = /^\(\d+\)\s+/u;

function applyTitleBadge(count: number): void {
  if (typeof document === 'undefined') return;
  const base = document.title.replace(TITLE_BADGE_PATTERN, '');
  document.title = count > 0 ? `(${count}) ${base}` : base;
}

// ─────────────────────────── Deep links ───────────────────────────

/** Rota do Rende → `rende://…`: `/jobs/25` vira `rende://jobs/25`. */
export function toDeepLink(route: string): string {
  return `${DESKTOP_URL_PREFIX}${route.replace(/^\/+/u, '')}`;
}

/** `rende://…` → rota do Rende, ou `null` quando o link não é nosso. O app traduz antes de navegar. */
export function fromDeepLink(url: string): string | null {
  if (!url.toLowerCase().startsWith(DESKTOP_URL_PREFIX)) return null;
  const rest = url.slice(DESKTOP_URL_PREFIX.length);
  return rest.startsWith('/') ? rest : `/${rest}`;
}

// ─────────────────────────── O cabeçalho do cliente ───────────────────────────

/** O sistema do app: no Mac a janela não tem a barra do sistema (o site desenha a faixa); no Windows, tem. */
export type DesktopPlatform = 'mac' | 'win';

/** Como o servidor lê o cabeçalho (`desktop/0.1.0;win`, ou `lite/0.8.24` do app da casa). Pura. Sem o sufixo, Mac. */
export function parseClientHeader(value: string | null | undefined): { kind: 'web' | 'desktop' | 'lite' | 'unknown'; version: string | null; platform: DesktopPlatform | null } {
  if (value === null || value === undefined || value === '') return { kind: 'unknown', version: null, platform: null };
  if (value === WEB_CLIENT_ID) return { kind: 'web', version: null, platform: null };
  const match = /^desktop\/(\d+\.\d+\.\d+[^;]*)(?:;(mac|win))?$/u.exec(value);
  if (match?.[1] !== undefined) return { kind: 'desktop', version: match[1], platform: match[2] === 'win' ? 'win' : 'mac' };
  const lite = /^lite\/(\d+\.\d+\.\d+.*)$/u.exec(value);
  if (lite?.[1] !== undefined) return { kind: 'lite', version: lite[1], platform: null };
  return { kind: 'unknown', version: null, platform: null };
}

/**
 * O Rende está dentro do app da casa? Lido do `<html>` que o servidor marcou (`data-client="lite"`), nunca de um
 * `isElectron`: é a mesma resposta no SSR e no cliente.
 */
export function insideLite(): boolean {
  if (typeof document === 'undefined') return false;
  return document.documentElement.getAttribute('data-client') === LITE_CLIENT_ID;
}
