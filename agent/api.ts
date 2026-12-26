/**
 * O CLIENTE DA API DO AGENTE — as rotas de `/api/agent/*`, com os esquemas de
 * `src/lib/agent/protocol.ts`: os MESMOS que o servidor usa, então o contrato não diverge (o agente
 * de mentira, `scripts/fake-agent.ts`, fala igual).
 *
 * Toda chamada é `POST` com JSON, leva o token em `Authorization: Bearer` e tem tempo máximo. A
 * resposta é conferida com o esquema do protocolo. Os erros saem em dois tipos:
 *
 *   - `AgentHttpError`: o servidor respondeu com erro (401, 409, 422…), ou com um corpo que não é o
 *     do protocolo (agente e servidor em versões diferentes);
 *   - `AgentNetworkError`: o servidor não respondeu (fora do ar, rede, tempo esgotado).
 *
 * `isRetryable` decide quem merece outra tentativa: a rede, os 5xx e o 429. Um 4xx não muda
 * tentando de novo — e o 409 (`TASK_NOT_HELD`) quer dizer "a tarefa não é mais sua: largue".
 */

import type { z } from 'zod';

import {
  AgentErrorBody,
  ClaimResponse,
  CompleteResponse,
  FailResponse,
  FrameResponse,
  HeartbeatResponse,
  HelloResponse,
  RecipesResponse,
  ReleaseResponse,
  StatusResponse,
  TestClaimResponse,
  TestCompleteResponse,
  TestPreviewUrlResponse,
  UploadUrlsResponse,
  YieldResponse,
  type ClaimedTask,
  type ClaimedTest,
  type ClaimSlot,
  type CompleteRequestInput,
  type FailRequestInput,
  type FrameRequestInput,
  type HelloRequestInput,
  type RecipesRequest,
  type ReleaseRequestInput,
  type StatusRequestInput,
  type TestCompleteRequestInput,
  type TestPreviewUrlRequest,
  type UploadUrlsRequest,
  type YieldRequestInput,
} from '../src/lib/agent/protocol';

/** O servidor respondeu, e com erro (ou com algo que não é o protocolo). */
export class AgentHttpError extends Error {
  constructor(
    readonly status: number,
    /** O `error.code` do corpo (`CONFLICT`, `VALIDATION`…), ou `BAD_RESPONSE`. */
    readonly code: string | null,
    /** O `error.details.reason` (`TASK_NOT_HELD`), quando há. */
    readonly reason: string | null,
    message: string,
  ) {
    super(message);
    this.name = 'AgentHttpError';
  }
}

/** O servidor não respondeu. */
export class AgentNetworkError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'AgentNetworkError';
  }
}

/** Vale tentar de novo? A rede, os 5xx, o 429 e o 408. */
export function isRetryable(error: unknown): boolean {
  if (error instanceof AgentNetworkError) return true;
  if (error instanceof AgentHttpError) return error.status >= 500 || error.status === 429 || error.status === 408;
  return false;
}

/** A tarefa não é mais desta máquina (`409 TASK_NOT_HELD`). */
export function isNotHeld(error: unknown): boolean {
  return error instanceof AgentHttpError && error.status === 409;
}

export interface AgentApi {
  hello(body: HelloRequestInput): Promise<HelloResponse>;
  /**
   * Pede tarefa num dos dois lados da máquina (marco 5). Sem `slot`: o de render, o de sempre. No de
   * render, a pista (0.8.0, de 0; sem ela, 0). `skipJobs` (0.12.0): os jobs cuja cena não coube aqui.
   * `wants` (21/12/2026): as receitas que este agente roda agora.
   */
  /** `redshiftVersion` (13/11/2026): a versão do Redshift que o agente conhece; sem ela, o corpo é o de antes. */
  claim(slot?: ClaimSlot, lane?: number, skipJobs?: readonly string[], wants?: ClaimWants, redshiftVersion?: string | null): Promise<ClaimedTask | null>;
  /** `framePercent` (15/10/2026): o percentual do frame que roda, da última linha "Progress: N%". */
  heartbeat(taskId: string, framesDone: number, framePercent?: number | null): Promise<HeartbeatResponse>;
  complete(taskId: string, body: CompleteRequestInput): Promise<CompleteResponse>;
  fail(taskId: string, body: FailRequestInput): Promise<FailResponse>;
  /** Devolve a tarefa: o agente parando, ou (0.12.0) a cena que não coube no disco (`no-space`). */
  release(taskId: string, body?: ReleaseRequestInput): Promise<ReleaseResponse>;
  /** Cedeu no fim de um frame para um job urgente (marco 5): os frames feitos e os arquivos deles. */
  yieldTask(taskId: string, body: YieldRequestInput): Promise<YieldResponse>;
  /** Os links (PUT) para subir as saídas da tarefa ao R2 (marco 4). */
  uploadUrls(taskId: string, files: UploadUrlsRequest['files']): Promise<UploadUrlsResponse>;
  /** Um frame terminou e os arquivos dele já estão no R2 (os frames ao vivo, 0.7.0). */
  saveFrame(taskId: string, body: FrameRequestInput): Promise<FrameResponse>;
  /** O estado da máquina e, de volta, o que o admin pediu (marco 9). */
  status?(body: StatusRequestInput): Promise<StatusResponse>;
  /** O teste de receita que o admin mandou para esta máquina (21/12/2026, etapa 4), ou `null`. */
  testClaim?(): Promise<ClaimedTest | null>;
  /** O resultado do teste de receita. */
  testComplete?(testId: string, body: TestCompleteRequestInput): Promise<TestCompleteResponse>;
  /** O link (PUT) para subir o frame do teste (a miniatura). */
  testPreviewUrl?(testId: string, body: TestPreviewUrlRequest): Promise<TestPreviewUrlResponse>;
  /** As receitas do banco (etapa 5): manda as que achou na máquina, recebe o texto das ligadas na farm. */
  recipes?(body: RecipesRequest): Promise<RecipesResponse>;
}

/** O que o agente pede no `claim`. */
export interface ClaimWants {
  /** As receitas (21/12/2026), só com um servidor que as conhece. */
  readonly recipes: readonly string[];
  /** As cenas que o lado de probe lê (`.c4d`, `.blend`, etapa 5). */
  readonly probeScenes?: readonly string[];
}

export interface ApiOptions {
  /** `https://render.example.com`, sem barra no fim. */
  readonly serverUrl: string;
  readonly token: string;
  readonly userAgent: string;
  /** O tempo máximo de uma chamada. Padrão: 30 s (o `complete`, com a lista de arquivos, tem 2 min). */
  readonly timeoutMs?: number;
  readonly fetch?: typeof fetch;
  /** O servidor disse `update: true` no `claim` ou no sinal de vida (marco 8): o admin pediu "Update agent". */
  readonly onUpdate?: () => void;
}

/** A frase de uma falha do `fetch` (Node e Bun escrevem diferente; nenhum dos dois traz o token). */
function fetchFailure(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'timed out';
  const cause = (error as { cause?: unknown }).cause;
  const code = (error as { code?: unknown }).code ?? (cause instanceof Error ? (cause as { code?: unknown }).code : undefined);
  return typeof code === 'string' && code !== '' ? `${code}: ${error.message}` : error.message;
}

export function createApi(options: ApiOptions): AgentApi {
  const fetchImpl = options.fetch ?? fetch;
  const headers = {
    authorization: `Bearer ${options.token}`,
    'content-type': 'application/json',
    'user-agent': options.userAgent,
  };

  async function call<T>(path: string, body: unknown, schema: z.ZodType<T>, timeoutMs = options.timeoutMs ?? 30_000): Promise<T> {
    let response: Response;
    try {
      response = await fetchImpl(`${options.serverUrl}${path}`, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      throw new AgentNetworkError(`Could not reach ${options.serverUrl} (${fetchFailure(error)}).`, { cause: error });
    }
    let text = '';
    try {
      text = await response.text();
    } catch (error) {
      throw new AgentNetworkError(`The answer from ${options.serverUrl} was cut (${fetchFailure(error)}).`, { cause: error });
    }
    let payload: unknown = null;
    try {
      payload = text === '' ? null : JSON.parse(text);
    } catch {
      payload = null;
    }
    if (!response.ok) {
      const parsed = AgentErrorBody.safeParse(payload);
      const reason = parsed.success ? parsed.data.error.details?.['reason'] : undefined;
      throw new AgentHttpError(
        response.status,
        parsed.success ? parsed.data.error.code : null,
        typeof reason === 'string' ? reason : null,
        parsed.success ? parsed.data.error.message : `The server answered ${path} with HTTP ${response.status}.`,
      );
    }
    const parsed = schema.safeParse(payload);
    if (!parsed.success) {
      throw new AgentHttpError(response.status, 'BAD_RESPONSE', null, `The server answered ${path} with something this agent does not understand. Are the agent and the server on the same version?`);
    }
    return parsed.data;
  }

  const taskPath = (taskId: string, action: string): string => `/api/agent/tasks/${encodeURIComponent(taskId)}/${action}`;

  return {
    hello: (body) => call('/api/agent/hello', body, HelloResponse),
    // Sem pulos, o corpo é o de antes: o servidor de antes não conhece `skipJobs` (e o ignoraria).
    claim: async (slot = 'render', lane = 0, skipJobs = [], asked, redshiftVersion) => {
      // `upscale` (marco 10): este agente sabe fazer upscale; o lado de render também recebe tarefa UPSCALE.
      const wants = {
        // As receitas (21/12/2026): o servidor que as conhece escolhe por elas.
        ...(asked === undefined ? {} : { recipes: [...asked.recipes] }),
        ...(asked?.probeScenes === undefined ? {} : { probeScenes: [...asked.probeScenes] }),
      };
      const redshift = typeof redshiftVersion === 'string' ? { redshiftVersion } : {};
      const reply = await call('/api/agent/claim', { slot, lane, upscale: true, ...(skipJobs.length === 0 ? {} : { skipJobs }), ...wants, ...redshift }, ClaimResponse);
      if (reply.update) options.onUpdate?.();
      return reply.task;
    },
    heartbeat: async (taskId, framesDone, framePercent) => {
      const reply = await call('/api/agent/heartbeat', { taskId, framesDone, ...(framePercent === undefined ? {} : { framePercent }) }, HeartbeatResponse);
      if (!reply.stop && reply.update) options.onUpdate?.();
      return reply;
    },
    complete: (taskId, body) => call(taskPath(taskId, 'complete'), body, CompleteResponse, 120_000),
    fail: (taskId, body) => call(taskPath(taskId, 'fail'), body, FailResponse),
    release: (taskId, body = {}) => call(taskPath(taskId, 'release'), body, ReleaseResponse),
    yieldTask: (taskId, body) => call(taskPath(taskId, 'yield'), body, YieldResponse, 120_000),
    uploadUrls: (taskId, files) => call(taskPath(taskId, 'upload-urls'), { files }, UploadUrlsResponse),
    saveFrame: (taskId, body) => call(taskPath(taskId, 'frames'), body, FrameResponse),
    status: async (body) => {
      const reply = await call('/api/agent/status', body, StatusResponse);
      if (reply.update) options.onUpdate?.();
      return reply;
    },
    testClaim: async () => (await call('/api/agent/tests/claim', {}, TestClaimResponse)).test,
    testComplete: (testId, body) => call(`/api/agent/tests/${encodeURIComponent(testId)}/complete`, body, TestCompleteResponse, 120_000),
    testPreviewUrl: (testId, body) => call(`/api/agent/tests/${encodeURIComponent(testId)}/preview-url`, body, TestPreviewUrlResponse),
    recipes: (body) => call('/api/agent/recipes', body, RecipesResponse),
  };
}
