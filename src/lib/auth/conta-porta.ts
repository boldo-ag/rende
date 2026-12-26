/**
 * A PORTA DE UM LOGIN DE FORA — vazia. O Rende sabe entrar por um servidor de contas externo (a "Conta" dos comentários),
 * e esta instalação não tem nenhum: o login é o de email e senha (`local.ts`). Quem quiser ligar um servidor OIDC começa
 * por aqui, por `conta.ts` e por `conta-token.ts`.
 */

export interface SessaoAtiva {
  readonly userId: string;
  readonly papeis: string[];
}

export interface ContaWeb {
  readonly nomeDoCookie: string;
  sessao(valor: string | null | undefined): Promise<SessaoAtiva | null>;
}

export interface ConfigDoMcp {
  issuer: string;
  recurso: string;
  urlDaFicha: string;
  escopos: string[];
  nome?: string;
}

export interface TokenDaConta {
  readonly sub: string;
}

export type Conferido = { ok: true; token: TokenDaConta } | { ok: false; resposta: Response };

export function conferirToken(_cfg: ConfigDoMcp, _authorization: string | null): Promise<Conferido> {
  return Promise.resolve({ ok: false, resposta: new Response(null, { status: 401 }) });
}

export function pareceTokenDaConta(_cfg: ConfigDoMcp, _authorization: string | null): boolean {
  return false;
}

/** A ficha do recurso (RFC 9728). */
export function metadadosDoRecurso(cfg: ConfigDoMcp): Record<string, unknown> {
  return { resource: cfg.recurso, authorization_servers: [cfg.issuer], scopes_supported: [...cfg.escopos, 'offline_access'], bearer_methods_supported: ['header'], resource_name: cfg.nome };
}
