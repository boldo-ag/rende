/**
 * Erros tipados do domínio (copiado de outro app nosso, com o nome do Rende).
 *
 * POR QUE ESTE ARQUIVO EXISTE
 * O route handler não pode ter lógica. Sem erros tipados ele precisaria de um `if` por caso
 * para escolher o status HTTP — e isso é lógica. Aqui cada erro do domínio já carrega o seu
 * `status`, o seu `code` estável e um `hint` acionável. O handler vira uma linha:
 *
 *     catch (err) { return errorResponse(err) }        // src/lib/server/api.ts
 *
 * O worker e o agente usam os mesmos erros: a mensagem que o painel mostra é a mesma que o
 * agente põe no log da tarefa.
 *
 * Saíram dois de outro app nosso: o `RevConflictError` (o conflito de edição do cronograma do Planner)
 * e o `UpgradeRequiredError` (o app desktop velho demais). Voltam quando houver o caso.
 *
 * `message` e `hint` são lidos por gente: ficam em INGLÊS.
 */

import type { ZodError } from 'zod';

/** O issue do Zod 4 sem depender do alias `ZodIssue`, que a v4 marcou como deprecated. */
type ZodIssueLike = ZodError['issues'][number];

// ─────────────────────────────── Códigos ───────────────────────────────

/**
 * Código estável do erro. É contrato de wire: o painel, o worker e o agente comparam contra
 * esta string. Renomear um código é breaking change.
 */
export type RendeErrorCode =
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'VALIDATION'
  | 'CONFLICT'
  | 'RATE_LIMITED'
  | 'INTERNAL';

/** Corpo JSON de qualquer resposta de erro da API. Formato único, sem exceção. */
export interface ErrorBody {
  readonly error: {
    readonly code: RendeErrorCode;
    readonly message: string;
    readonly hint?: string;
    readonly details?: Readonly<Record<string, unknown>>;
  };
}

export interface RendeErrorOptions {
  /** O que fazer a seguir. É o que transforma erro em instrução. */
  readonly hint?: string;
  /** Dado estruturado seguro para o cliente. NUNCA dado interno ou segredo. */
  readonly details?: Readonly<Record<string, unknown>>;
  readonly cause?: unknown;
}

// ─────────────────────────────── Base ───────────────────────────────

/** Marca de realm-safe: `instanceof` falha entre bundles; esta propriedade não. */
const RENDE_ERROR_BRAND = '__rendeError' as const;

export abstract class RendeError extends Error {
  abstract readonly code: RendeErrorCode;
  abstract readonly status: number;

  readonly hint: string | undefined;
  readonly details: Readonly<Record<string, unknown>> | undefined;
  readonly [RENDE_ERROR_BRAND] = true as const;

  constructor(message: string, options: RendeErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = new.target.name;
    this.hint = options.hint;
    this.details = options.details;
  }

  /** O corpo que vai no wire. É o único formato de erro da API. */
  toBody(): ErrorBody {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.hint === undefined ? {} : { hint: this.hint }),
        ...(this.details === undefined ? {} : { details: this.details }),
      },
    };
  }

  toJSON(): ErrorBody {
    return this.toBody();
  }
}

export function isRendeError(value: unknown): value is RendeError {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Record<string, unknown>)[RENDE_ERROR_BRAND] === true
  );
}

// ─────────────────────────── Erros concretos ───────────────────────────

/** 401 — não há sessão válida. */
export class UnauthorizedError extends RendeError {
  readonly code = 'UNAUTHORIZED' as const;
  readonly status = 401;

  constructor(message = 'You need to sign in to do that.', options: RendeErrorOptions = {}) {
    super(message, { hint: 'Sign in to Rende first.', ...options });
  }
}

/** 403 — a identidade existe, mas não pode fazer isso (papel insuficiente). */
export class ForbiddenError extends RendeError {
  readonly code = 'FORBIDDEN' as const;
  readonly status = 403;

  constructor(message = 'You do not have access to this.', options: RendeErrorOptions = {}) {
    super(message, options);
  }
}

/**
 * 404 — a entidade não existe, ou a referência não resolve.
 * `entity` + `ref` alimentam o hint que um cliente (gente ou agente) usa para se corrigir.
 */
export class NotFoundError extends RendeError {
  readonly code = 'NOT_FOUND' as const;
  readonly status = 404;

  readonly entity: string;
  readonly ref: string | undefined;

  constructor(entity: string, ref?: string, options: RendeErrorOptions = {}) {
    super(ref === undefined ? `${entity} not found.` : `${entity} "${ref}" not found.`, {
      details: { entity, ...(ref === undefined ? {} : { ref }) },
      ...options,
    });
    this.entity = entity;
    this.ref = ref;
  }
}

export interface ValidationIssue {
  /** Caminho do campo, já achatado: `job.frames`. */
  readonly path: string;
  readonly message: string;
  readonly code: string;
}

/**
 * 422 — a entrada não vale. Nasce do Zod (`fromZodError`) ou de uma regra do domínio que lê
 * texto da pessoa — a lista de frames (`src/lib/frames.ts`) é a primeira.
 */
export class ValidationError extends RendeError {
  readonly code = 'VALIDATION' as const;
  readonly status = 422;

  readonly issues: readonly ValidationIssue[];

  constructor(
    message = 'Some fields are invalid.',
    issues: readonly ValidationIssue[] = [],
    options: RendeErrorOptions = {},
  ) {
    super(message, { details: { issues }, ...options });
    this.issues = issues;
  }
}

/**
 * 409 — a regra de negócio recusa a operação no estado atual.
 * Ex.: cancelar um job que já terminou.
 */
export class ConflictError extends RendeError {
  readonly code = 'CONFLICT' as const;
  readonly status = 409;

  /** Sub-código legível: `JOB_ALREADY_DONE`, … */
  readonly reason: string;

  constructor(reason: string, message: string, options: RendeErrorOptions = {}) {
    super(message, { details: { reason }, ...options });
    this.reason = reason;
  }
}

/** 429 — muitas tentativas. */
export class RateLimitedError extends RendeError {
  readonly code = 'RATE_LIMITED' as const;
  readonly status = 429;

  constructor(retryAfterSeconds: number, options: RendeErrorOptions = {}) {
    super('Too many attempts. Try again in a moment.', {
      details: { retryAfterSeconds },
      ...options,
    });
  }
}

/**
 * 500 — o balde de tudo que não é do domínio.
 * A mensagem é genérica de propósito: detalhe de exceção interna não vai para o wire.
 */
export class InternalError extends RendeError {
  readonly code = 'INTERNAL' as const;
  readonly status = 500;

  constructor(message = 'Something went wrong on our side.', options: RendeErrorOptions = {}) {
    super(message, options);
  }
}

// ─────────────────────────── Tradução ───────────────────────────

/** Achata um issue do Zod no formato de wire. */
function toValidationIssue(issue: ZodIssueLike): ValidationIssue {
  return {
    path: issue.path.length === 0 ? '(root)' : issue.path.map(String).join('.'),
    message: issue.message,
    code: issue.code,
  };
}

/** Converte um `ZodError` num `ValidationError` — a única ponte Zod → HTTP. */
export function fromZodError(error: ZodError, message?: string): ValidationError {
  const issues = error.issues.map(toValidationIssue);
  const first = issues[0];
  return new ValidationError(
    message ?? (first === undefined ? 'Some fields are invalid.' : `${first.path}: ${first.message}`),
    issues,
    { cause: error },
  );
}

/** Reconhece um `ZodError` sem depender de `instanceof` (que quebra entre cópias do zod). */
function isZodError(value: unknown): value is ZodError {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { name?: unknown }).name === 'ZodError' &&
    Array.isArray((value as { issues?: unknown }).issues)
  );
}

/**
 * A tradução única de qualquer throw para uma resposta HTTP.
 * É o corpo inteiro do `catch` de todo route handler — por isso o handler não tem lógica.
 *
 * `onUnexpected` recebe o erro cru (para um log ou um Sentry). Nada dele vai para o wire.
 */
export function toErrorResponse(
  error: unknown,
  onUnexpected?: (error: unknown) => void,
): { status: number; body: ErrorBody } {
  if (isRendeError(error)) {
    return { status: error.status, body: error.toBody() };
  }
  if (isZodError(error)) {
    const validation = fromZodError(error);
    return { status: validation.status, body: validation.toBody() };
  }
  onUnexpected?.(error);
  const internal = new InternalError(undefined, { cause: error });
  return { status: internal.status, body: internal.toBody() };
}

/** Açúcar para o caminho feliz do handler: garante `Error` em qualquer throw. */
export function ensureError(value: unknown): Error {
  return value instanceof Error ? value : new InternalError(String(value), { cause: value });
}
