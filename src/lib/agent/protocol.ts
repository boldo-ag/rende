/**
 * O PROTOCOLO DO AGENTE — o contrato entre o servidor e a máquina de render.
 *
 * Tudo `POST`, JSON, com `Authorization: Bearer rende_m_…` (o token da máquina). Os esquemas
 * moram aqui, e não na rota, porque o agente de verdade (TypeScript compilado com Bun) vai
 * importar ESTE arquivo: os dois lados validam com o mesmo zod, e o contrato não diverge.
 *
 * POR ISSO ESTE ARQUIVO SÓ IMPORTA `zod`. Nada de `@/lib/…`, Prisma, Next ou React: o agente
 * não tem banco nem servidor, e um import a mais aqui vira uma dependência a mais no executável.
 *
 *   /api/agent/hello                 a máquina se apresenta; volta o nome e os tempos
 *   /api/agent/claim                 pede tarefa (num dos dois lados); volta a tarefa ou `{ task: null }`
 *   /api/agent/heartbeat             sinal de vida (a cada 15 s); renova o aluguel, ou `stop`, ou `yield`
 *   /api/agent/tasks/:id/complete    terminou (os arquivos e, no probe, o JSON do probe)
 *   /api/agent/tasks/:id/fail        falhou (o erro e o fim do log)
 *   /api/agent/tasks/:id/release     o agente vai parar e devolve a tarefa (volta como LOST)
 *   /api/agent/tasks/:id/upload-urls links assinados (PUT) para subir as saídas da tarefa ao R2
 *   /api/agent/tasks/:id/yield       cedeu no fim de um frame: os frames feitos ficam, o resto volta
 *   /api/agent/tasks/:id/frames      um frame terminou e já está no R2: registra os arquivos e conta
 *   /api/agent/status                o estado da máquina (a cada 30 s, marco 9); volta o que o admin pediu
 *
 * O R2 (marco 4): o `claim` manda a cena como um link assinado de leitura (`scene.url`, 1 h), e o
 * agente sobe cada saída por um link assinado de escrita (um por arquivo, com o tamanho exato, 15
 * min), só da tarefa que ele segura. A chave vai no `complete`.
 *
 * A URGÊNCIA (marco 5, notas internas): a máquina tem DOIS LADOS — o de render (o de
 * sempre: probe ou render, com o probe na frente) e o de probe (só probe, ao lado de um render). O
 * `claim` diz o lado (`slot`; sem ele, `render`, como o agente de antes). E, quando um job urgente
 * espera sem máquina livre, o sinal de vida responde `yield: true`: o agente termina o frame atual,
 * mata o C4D, sobe os frames prontos e chama `yield`. O agente de antes ignora o `yield` (o zod
 * descarta o campo) e só termina o bloco dele.
 *
 * OS FRAMES AO VIVO (0.7.0): o agente não espera o bloco inteiro. Cada frame que termina (a imagem
 * principal e os AOVs dele parados: o C4D começou o frame seguinte, ou os arquivos não mudam há 5 s)
 * sobe para o R2 pelos links de sempre (`upload-urls`) e é registrado em `tasks/:id/frames` — o painel
 * mostra o frame na hora. Os frames registrados são sempre os PRIMEIROS da tarefa, em ordem. O
 * `complete` e o `yield` aceitam arquivos já registrados (trocam pelo nome, sem duplicar), e a tarefa
 * que sai de RUNNING sem terminar é cortada no que foi registrado. Só com `hello.liveFrames`: o
 * servidor de antes não tem a rota. O agente de antes não chama a rota, e tudo segue como era.
 *
 * AS PISTAS (0.8.0, "duas pistas por máquina"): cada frame tem uma fase de CPU fora do Redshift
 * (preparar a cena, gravar PNG, EXR e Cryptomatte, quase tudo num núcleo só) e a fase de GPU do
 * Redshift, uma depois da outra — e as GPUs ficam paradas na fase de CPU. Com `renderLanes: 2`, o
 * agente roda dois `Commandline` ao mesmo tempo, cada um com metade das GPUs (`-redshift-gpu i`):
 * um usa a CPU enquanto o outro usa as GPUs (o "GPUs per task" do Deadline). O `hello` diz quantas
 * pistas a máquina tem (`renderLanes`) e o servidor responde quantas ele aceita; o `claim` do lado
 * de render diz a pista (`lane`, de 0). Cada pista segura no máximo UMA tarefa: pedir numa pista
 * segurando uma tarefa NELA é o agente que reiniciou (a antiga volta como LOST, cortada nos frames
 * registrados). O agente de antes não manda nada disso: é a pista 0 de uma máquina de uma pista. E o
 * `complete` leva, opcional, os tempos de cada frame lidos do log (`timings`).
 *
 * As regras do outro lado (a fila, o aluguel, as três falhas) estão em `src/lib/jobs/queue.ts`.
 * Os nomes de campo são em inglês; o JSON do probe é o do `c4d/probe.py`, com as chaves dele.
 */

import { z } from 'zod';

import { RecipeId, SCENE_EXTENSION } from '../recipes/schema';

// ─────────────────────────────── Os tempos ───────────────────────────────

/** O sinal de vida, durante uma tarefa. */
export const HEARTBEAT_SECONDS = 15;

/** A espera entre dois pedidos de tarefa, quando a fila está vazia. */
export const POLL_SECONDS = 5;

/** O aluguel: sem sinal de vida por este tempo, a tarefa volta para a fila (como LOST). */
export const LEASE_SECONDS = 180;

/** O link de leitura da cena que o `claim` manda (a especificação do marco 4: 1 h). */
export const SCENE_URL_SECONDS = 3600;

/** O link de escrita de cada saída (`upload-urls`): curto, e o agente pede outro se vencer. */
export const OUTPUT_URL_SECONDS = 900;

/** Quantas saídas um pedido de `upload-urls` assina de uma vez. */
export const UPLOAD_URLS_BATCH = 50;

/** O maior arquivo de saída que sobe num PUT só (o teto do S3 e do R2 é 5 GiB). */
export const MAX_OUTPUT_BYTES = 5 * 1024 ** 3;

/**
 * Quantas pistas de render uma máquina pode ter (0.8.0). Duas é o pedido (uma usa a CPU enquanto a
 * outra usa as GPUs); o teto existe para um número digitado errado não virar dezenas de C4D.
 */
export const MAX_RENDER_LANES = 8;

// ─────────────────────────────── O token ───────────────────────────────

/** O começo de todo token de máquina: é o que um scanner de segredo reconhece. */
export const MACHINE_TOKEN_PREFIX = 'rende_m_';

/** `rende_m_` + 32 bytes aleatórios em base64url (43 caracteres). */
export const MACHINE_TOKEN_PATTERN = /^rende_m_[A-Za-z0-9_-]{43}$/u;

// ─────────────────────────────── Peças ───────────────────────────────

/** O sistema da máquina. É o que casa com o `requiresOs` do job. */
export const AGENT_OS = ['windows', 'linux', 'macos'] as const;
export const AgentOs = z.enum(AGENT_OS);
export type AgentOs = z.infer<typeof AgentOs>;

/** O maior número de frames que uma tarefa (ou um job) pode ter. O mesmo de `src/lib/frames.ts`. */
const MAX_FRAMES = 100_000;

/** Um id de tarefa (cuid). */
const TaskId = z.string().trim().min(1).max(64);

/**
 * O caminho de um arquivo de saída: RELATIVO à pasta do job, sem `..`, sem raiz e sem letra de
 * disco. A barra invertida do Windows vale (o servidor troca por `/`).
 */
export function isSafeRelativePath(path: string): boolean {
  if (path.length === 0 || path.length > 1024 || path.includes('\0')) return false;
  const normalized = path.replace(/\\/gu, '/');
  if (normalized.startsWith('/') || /^[A-Za-z]:/u.test(normalized)) return false;
  return normalized.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

/** O caminho de uma saída, relativo à pasta do job. */
const OutputName = z.string().refine(isSafeRelativePath, 'Use a relative path inside the job output folder, like "frames/shot_0001.exr".');

export const OutputFileReport = z.object({
  name: OutputName,
  bytes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  /** O frame do arquivo. `null`: um arquivo que não é de um frame só. */
  frame: z.number().int().nullable().default(null),
  /**
   * Onde o arquivo ficou no R2 (`frames/job-12/<name>`), quando o agente o subiu pelo link de
   * `upload-urls`. O servidor confere que é a chave deste nome neste job. `null`: não subiu (o
   * servidor sem bucket, em dev).
   */
  key: z.string().min(1).max(1024).nullable().default(null),
});
export type OutputFileReport = z.infer<typeof OutputFileReport>;

// ─────────────────────────────── O probe ───────────────────────────────

/**
 * Um campo que o `probe.py` não conseguiu ler vira `{ erro }` (o `tenta` de lá): o probe nunca
 * cai por um campo só.
 */
const ProbeFieldError = z.object({ erro: z.string() });

/** A faixa de frames de um render setting (`faixa_de_frames` no `probe.py`). */
export const ProbeFrames = z.looseObject({
  modo: z.string().optional(),
  inicio: z.number().int(),
  fim: z.number().int(),
  passo: z.number().int().min(1),
});
export type ProbeFrames = z.infer<typeof ProbeFrames>;

const ProbeRender = z.looseObject({
  largura: z.number().int().optional(),
  altura: z.number().int().optional(),
  frames: z.union([ProbeFrames, ProbeFieldError]).optional(),
});

const ProbeTake = z.looseObject({
  nome: z.string(),
  atual: z.boolean().optional(),
  frames: z.union([ProbeFrames, ProbeFieldError]).optional(),
  largura: z.number().int().optional(),
  altura: z.number().int().optional(),
});

const ProbeMissing = z.looseObject({
  arquivo: z.string().nullable(),
  dono: z.string().nullable().optional(),
  usado: z.boolean().nullable().optional(),
  /** v3: `padrao`, `redshift`, `outro`, ou `null` (o dono não é material: uma luz com gobo). */
  tipoMaterial: z.string().nullable().optional(),
  /** v3: faltando + em uso + material padrão do C4D — o Commandline aborta o render ("Asset missing"). */
  bloqueia: z.boolean().optional(),
});

const ProbeAssets = z.looseObject({
  total: z.number().int().optional(),
  faltando: z.number().int().optional(),
  /** v2: as faltando que entram no render (material em uso, objeto). */
  faltandoEmUso: z.number().int().optional(),
  /** v3: as que bloqueiam o envio (a lista vem com elas primeiro, e é cortada em 30). */
  bloqueiam: z.number().int().optional(),
  /** v2: cada uma com o dono. */
  lista: z.array(ProbeMissing).optional(),
  /** v1: só os nomes. */
  exemplos: z.array(z.string()).optional(),
});

/**
 * O resultado do `c4d/probe.py`, como o agente manda no fim da tarefa de probe. Só `ok: true`
 * entra aqui: o probe que não leu a cena é uma FALHA, e vai por `/fail` com o erro dele.
 *
 * Os objetos são "soltos" (`looseObject`): o JSON inteiro é guardado no job, e um campo novo do
 * probe não pode derrubar o protocolo. Só o que o servidor usa é conferido.
 */
export const ProbeResult = z.looseObject({
  ok: z.literal(true),
  versaoC4D: z.number().int().optional(),
  render: z.union([ProbeRender, ProbeFieldError]).optional(),
  takes: z.union([z.array(ProbeTake), ProbeFieldError]).optional(),
  assets: z.union([ProbeAssets, ProbeFieldError]).optional(),
});
export type ProbeResult = z.infer<typeof ProbeResult>;

/** Quantas receitas um agente pode dizer que roda (21/12/2026). */
export const MAX_RECIPES = 50;

/**
 * A versão do Redshift (13/11/2026): `2026.9.0`. O agente lê do console do `Commandline` ("Redshift Version:
 * 2026.9.0") ou do que a VM instalou. `null`: não sabe. Um job nunca mistura versões (`claimNextTaskRow`).
 */
export const RedshiftVersion = z.string().trim().regex(/^\d{4}\.\d{1,3}\.\d{1,3}$/u).max(32);

// ─────────────────────────────── hello ───────────────────────────────

export const HelloRequest = z.object({
  os: AgentOs,
  hostname: z.string().trim().min(1).max(255),
  agentVersion: z.string().trim().min(1).max(64),
  /** A versão do C4D instalada (`2026.4`). `null`: a máquina ainda não tem C4D. */
  c4dVersion: z.string().trim().min(1).max(64).nullable().default(null),
  gpuCount: z.number().int().min(0).max(64),
  gpuNames: z.array(z.string().trim().min(1).max(255)).max(64).default([]),
  /**
   * Quantas pistas de render o agente roda (0.8.0): cada uma é um `Commandline` com a parte dela das
   * GPUs, e segura no máximo uma tarefa. O agente de antes não manda: 1.
   */
  renderLanes: z.number().int().min(1).max(MAX_RENDER_LANES).default(1),
  /** A versão do Redshift (13/11/2026). O agente de antes não manda (`undefined`: a máquina fica como estava). */
  redshiftVersion: RedshiftVersion.nullable().optional(),
  /**
   * As receitas que o agente roda (21/12/2026), com a versão do programa quando sabe. O agente de antes não
   * manda: o servidor conta o Redshift.
   */
  recipes: z
    .array(z.object({ id: RecipeId, version: z.string().trim().min(1).max(64).nullable().default(null) }))
    .max(MAX_RECIPES)
    .optional(),
});
/** O que o servidor lê (com os padrões aplicados). O agente monta um `HelloRequestInput`. */
export type HelloRequest = z.infer<typeof HelloRequest>;
export type HelloRequestInput = z.input<typeof HelloRequest>;

export const HelloResponse = z.object({
  machine: z.object({ id: z.string(), name: z.string(), enabled: z.boolean() }),
  heartbeatSeconds: z.number().int().positive(),
  pollSeconds: z.number().int().positive(),
  leaseSeconds: z.number().int().positive(),
  /**
   * O servidor aceita o `claim` com `slot: 'probe'` (marco 5). O servidor de antes não manda o
   * campo — e trataria o pedido do lado de probe como um agente que reiniciou, devolvendo o render
   * para a fila. Por isso o agente só abre o lado de probe com `true`.
   */
  probeSlot: z.boolean().default(false),
  /**
   * O servidor aceita `tasks/:id/frames` (0.7.0, os frames ao vivo). O de antes não manda o campo, e
   * o agente sobe tudo no fim da tarefa, como antes.
   */
  liveFrames: z.boolean().default(false),
  /**
   * Quantas pistas de render o servidor deixa esta máquina rodar (0.8.0): as que ela pediu no
   * `hello`. O servidor de antes não manda o campo (1) — e trataria o `claim` da segunda pista como
   * um agente que reiniciou, devolvendo a tarefa da primeira para a fila. Por isso o agente só abre
   * mais de uma pista quando o servidor diz que aceita.
   */
  renderLanes: z.number().int().min(1).max(MAX_RENDER_LANES).default(1),
  /** O servidor aceita `/api/agent/status` (marco 9). O de antes não manda: o agente não manda o estado. */
  maintenance: z.boolean().default(false),
  /**
   * O servidor conhece as receitas (21/12/2026): o `claim` aceita `recipes`, e a tarefa vem com a
   * receita do job (`recipe`). O de antes não manda: o agente fala como antes.
   */
  recipes: z.boolean().default(false),
  /**
   * O servidor tem os testes de receita (21/12/2026, etapa 4): a pista 0 pergunta em `tests/claim`, entre uma
   * tarefa e outra, se o admin mandou um teste para esta máquina. O de antes não manda: o agente não pergunta.
   */
  recipeTests: z.boolean().default(false),
  /**
   * `recipeSync` (etapa 5): a rota `recipes` existe — o agente pega as receitas do banco, procura cada programa
   * na máquina e diz quais achou. O de antes não manda: só as receitas que vêm dentro do agente.
   */
  recipeSync: z.boolean().default(false),
});
export type HelloResponse = z.infer<typeof HelloResponse>;

// ─────────────────────────────── recipes (etapa 5) ───────────────────────────────

/** Uma receita que o agente achou na máquina: o id e a versão do programa (`5.3.1`; nula, quando não diz). */
export const FoundRecipe = z.object({ id: RecipeId, version: z.string().trim().max(64).nullable() });

/**
 * `POST /api/agent/recipes` (21/12/2026, etapa 5): o agente manda as receitas do banco que achou na máquina
 * (`found`; vazio na primeira vez) e recebe o texto das que estão ligadas na farm. A que vem dentro do agente
 * (o Redshift) segue pelo `hello`.
 */
export const RecipesRequest = z.object({ found: z.array(FoundRecipe).max(MAX_RECIPES).default([]) });
export type RecipesRequest = z.input<typeof RecipesRequest>;

export const RecipesResponse = z.object({
  recipes: z.array(z.object({ id: RecipeId, version: z.number().int().min(1), adapter: z.string().max(40), yaml: z.string().max(200_000) })).max(MAX_RECIPES),
});
export type RecipesResponse = z.infer<typeof RecipesResponse>;

// ─────────────────────────────── claim ───────────────────────────────

/**
 * Os dois lados da máquina (marco 5). `render`: o de sempre — pega probe ou render, com o probe na
 * frente. `probe`: só probe, ao lado de um render (a leitura da cena roda em paralelo; o teste na
 * torre mostrou que as duas juntas funcionam). Uma máquina segura no máximo UMA tarefa em cada lado:
 * pedir de um lado segurando uma tarefa NESSE lado quer dizer que o agente reiniciou, e a antiga
 * volta para a fila como LOST.
 */
export const CLAIM_SLOTS = ['render', 'probe'] as const;
export const ClaimSlot = z.enum(CLAIM_SLOTS);
export type ClaimSlot = z.infer<typeof ClaimSlot>;

/** Quantos jobs um `claim` pode pedir para pular (0.12.0). */
export const MAX_SKIP_JOBS = 50;

/**
 * Pedir tarefa leva o lado (sem ele, `render`: o agente de antes manda `{}`) e, no lado de render, a
 * pista (0.8.0, de 0 a `renderLanes - 1`; sem ela, 0). No lado de probe a pista não conta: há um lado
 * de probe só por máquina. A máquina é a do token.
 *
 * `skipJobs` (0.12.0): os jobs que esta máquina não pega agora — a cena deles não coube no disco
 * dela. Nenhuma tarefa desses jobs vem; as outras máquinas pegam.
 */
export const ClaimRequest = z.object({
  slot: ClaimSlot.default('render'),
  lane: z
    .number()
    .int()
    .min(0)
    .max(MAX_RENDER_LANES - 1)
    .default(0),
  skipJobs: z.array(z.string().trim().min(1).max(64)).max(MAX_SKIP_JOBS).default([]),
  /**
   * Marco 10: o agente sabe fazer upscale (o upscayl-bin). Só então o lado de render recebe tarefa
   * UPSCALE. O agente de antes não manda: `false`.
   */
  upscale: z.boolean().default(false),
  /**
   * As receitas (21/12/2026): as dos jobs cujos frames o agente pega agora. Só com a máquina ligada
   * para cada uma. O agente de antes não manda: o Redshift.
   */
  recipes: z.array(RecipeId).max(MAX_RECIPES).optional(),
  /**
   * As cenas que o lado de probe deste agente sabe ler (etapa 5, 21/12/2026): `.c4d` (com o C4D) e `.blend` (com
   * o Blender). O agente de antes não manda: só o `.c4d`.
   */
  probeScenes: z.array(z.string().regex(SCENE_EXTENSION)).max(10).optional(),
  /** A versão do Redshift que o agente viu no último render (13/11/2026). O agente de antes não manda. */
  redshiftVersion: RedshiftVersion.nullable().optional(),
});
export type ClaimRequest = z.infer<typeof ClaimRequest>;
export type ClaimRequestInput = z.input<typeof ClaimRequest>;

/** Os frames de uma tarefa de render: o `Commandline -frame start end step`. */
export const TaskFrames = z.object({
  start: z.number().int(),
  end: z.number().int(),
  step: z.number().int().positive(),
  count: z.number().int().positive(),
});
export type TaskFrames = z.infer<typeof TaskFrames>;

/** As escalas do upscale (marco 10): o modelo é 4×; com 2×, o upscayl-bin reduz o resultado. */
export const UPSCALE_SCALES = [2, 4] as const;
export const UpscaleScale = z.union([z.literal(2), z.literal(4)]);
export type UpscaleScale = z.infer<typeof UpscaleScale>;

/** Os modelos do upscale (marco 10): hoje, só o Remacri. */
export const UPSCALE_MODELS = ['remacri-4x'] as const;
export const UpscaleModel = z.enum(UPSCALE_MODELS);
export type UpscaleModel = z.infer<typeof UpscaleModel>;

/** Quantas imagens uma tarefa de upscale leva: o modelo carrega uma vez por bloco. */
export const UPSCALE_CHUNK = 10;

/** Uma imagem de entrada de uma tarefa de upscale. */
export const UpscaleInput = z.object({
  /** O nome (no job de render, o da imagem principal: `shot0001.png`; no avulso, o do zip). */
  name: z.string().min(1).max(1024),
  /** O frame (no avulso, o índice da imagem). */
  frame: z.number().int(),
  /** O link assinado de leitura no R2 (job de render). `null`: a imagem vem do zip da cena (avulso). */
  url: z.string().nullable(),
});
export type UpscaleInput = z.infer<typeof UpscaleInput>;

/**
 * O que uma tarefa UPSCALE faz (marco 10): a escala, o modelo, as imagens e onde as saídas vão. No job
 * de render, as saídas vão para `upscaled/` (o original fica); no avulso, para a raiz.
 */
export const TaskUpscale = z.object({
  scale: UpscaleScale,
  model: UpscaleModel,
  /** `upscaled/` no job de render; vazio no avulso. */
  outputPrefix: z.string().max(64),
  /** As imagens vêm do zip da cena (o job avulso), e não de links. */
  fromScene: z.boolean(),
  inputs: z.array(UpscaleInput).max(10_000),
});
export type TaskUpscale = z.infer<typeof TaskUpscale>;

export const ClaimedTask = z.object({
  id: z.string(),
  kind: z.enum(['PROBE', 'RENDER', 'UPSCALE']),
  /** A ordem da tarefa no job (o probe é 0). */
  index: z.number().int().min(0),
  /** Quantas vezes ela já foi pega, contando esta. */
  attempt: z.number().int().positive(),
  /** `null` no probe. */
  frames: TaskFrames.nullable(),
  job: z.object({
    id: z.string(),
    number: z.number().int().positive(),
    name: z.string(),
    scene: z.object({
      /** O `.c4d` (no zip, o caminho dentro dele). */
      file: z.string(),
      /** A chave da cena: `cenas/<id>/<arquivo>` no R2, ou `file:/…` (só em dev). */
      key: z.string().nullable(),
      bytes: z.number().int().min(0).nullable(),
      hash: z.string().nullable(),
      /** O link assinado de leitura da cena no R2 (`SCENE_URL_SECONDS`). `null`: a chave não é do R2. */
      url: z.string().nullable().default(null),
    }),
    /** O take a renderizar. `null`: o take atual da cena. */
    take: z.string().nullable(),
    /**
     * O take vai no nome dos arquivos (22/10/2026): o job é de vários takes mandados juntos, e os frames saem
     * `<cena>_<take>0001.png`. O servidor de antes não manda (`false`); o agente de antes ignora.
     */
    takeInName: z.boolean().default(false),
    c4dVersion: z.string().nullable(),
  }),
  /**
   * A receita do job (21/12/2026): o id, a versão em que o job nasceu e o YAML dela (`null`: o servidor ainda não
   * tem o texto; o agente usa a embutida). O servidor de antes não manda: o Redshift.
   */
  recipe: z.object({ id: RecipeId, version: z.number().int().min(1), yaml: z.string().max(200_000).nullable() }).nullable().default(null),
  /** O servidor tem o bucket: as saídas sobem pelo `upload-urls` antes do `complete`. */
  uploadOutputs: z.boolean().default(false),
  /** Só na tarefa UPSCALE (marco 10). */
  upscale: TaskUpscale.nullable().default(null),
});
export type ClaimedTask = z.infer<typeof ClaimedTask>;

/**
 * `update: true` (marco 8): o admin pediu "Update agent". Nenhuma tarefa vem; o agente para o que faz,
 * baixa a versão nova e reinicia. O servidor de antes não manda: `false`.
 */
export const ClaimResponse = z.object({ task: ClaimedTask.nullable(), update: z.boolean().default(false) });
export type ClaimResponse = z.infer<typeof ClaimResponse>;

// ─────────────────────────────── heartbeat ───────────────────────────────

export const HeartbeatRequest = z.object({
  taskId: TaskId,
  /** Os frames que já saíram (contados pelos arquivos na pasta de saída). */
  framesDone: z.number().int().min(0).max(MAX_FRAMES),
  /**
   * O percentual do frame que roda agora (15/10/2026), da última linha "Progress: N%" do C4D; `null`
   * antes da primeira. O agente de antes não manda, e o servidor de antes ignora.
   */
  framePercent: z.number().min(0).max(100).nullable().optional(),
});
export type HeartbeatRequest = z.infer<typeof HeartbeatRequest>;

/**
 * `stop: true` manda o agente largar a tarefa: ela foi cancelada (`canceled`) ou não é mais
 * desta máquina (`not-held` — voltou para a fila e outra pegou, por exemplo).
 *
 * `yield: true` (marco 5) pede para a máquina CEDER: um job urgente espera e não há máquina livre.
 * O agente termina o frame atual, mata o C4D, sobe os frames prontos e chama `tasks/:id/yield`. Se
 * a tarefa terminar antes, segue o `complete` normal. O agente de antes não conhece o campo, e só
 * termina o bloco.
 */
export const HeartbeatResponse = z.discriminatedUnion('stop', [
  // `update` (marco 8): o admin pediu "Update agent" — o agente para na hora, como no `claim`.
  z.object({ stop: z.literal(false), leaseSeconds: z.number().int().positive(), yield: z.boolean().default(false), update: z.boolean().default(false) }),
  z.object({ stop: z.literal(true), reason: z.enum(['canceled', 'not-held']) }),
]);
export type HeartbeatResponse = z.infer<typeof HeartbeatResponse>;

// ─────────────────────────────── Os tempos do log (0.8.0) ───────────────────────────────

/** Uns segundos medidos; `null`: a linha que diria isso não veio no log. */
const Seconds = z
  .number()
  .min(0)
  .max(30 * 24 * 3600)
  .nullable();

/**
 * O tempo de UM frame, lido do log do `Commandline` (`agent/timings.ts`). Onde a fase de CPU fora do
 * Redshift vai: antes dele (o C4D avaliando a cena) e depois (o C4D gravando a imagem principal e o
 * multipass). `extractSeconds` e `aovSeconds` só vêm com o log do Redshift em `Debug`.
 */
export const FrameTiming = z.object({
  frame: z.number().int(),
  /** Do começo do frame ao começo do seguinte (o último: ao fim do render). */
  seconds: Seconds,
  /** O Redshift renderizando ("Rendering time"). */
  redshiftSeconds: Seconds,
  /** O Redshift extraindo a cena (o `Update` do "Summary: Profile"). */
  extractSeconds: Seconds,
  /** O Redshift gravando os AOVs com arquivo próprio, o Cryptomatte (o `Output` do "Summary: Profile"). */
  aovSeconds: Seconds,
  /** O C4D antes do Redshift: do "Rendering frame N" ao Redshift começar. */
  beforeSeconds: Seconds,
  /** O C4D depois do Redshift: do fim dele ao frame seguinte (gravar as imagens). */
  afterSeconds: Seconds,
});
export type FrameTiming = z.infer<typeof FrameTiming>;

/** Os tempos de uma tarefa: o nível do log, a abertura do C4D e da cena, e cada frame. */
export const TaskTimings = z.object({
  /** O nível do log do Redshift (`-redshift-log-console`): `Info` ou `Debug`. */
  redshiftLog: z.string().trim().min(1).max(16),
  /** Do lançamento do `Commandline` ao primeiro frame (abrir o C4D e a cena). */
  startupSeconds: Seconds,
  frames: z.array(FrameTiming).max(10_000),
  /** A versão do Redshift que o `Commandline` escreveu no console (13/11/2026). O agente de antes não manda. */
  redshiftVersion: RedshiftVersion.nullable().optional(),
});
export type TaskTimings = z.infer<typeof TaskTimings>;

// ─────────────────────────────── complete ───────────────────────────────

export const CompleteRequest = z.object({
  framesDone: z.number().int().min(0).max(MAX_FRAMES),
  /** O tempo do render, em segundos (o que o agente mediu). */
  renderSeconds: z.number().min(0).max(30 * 24 * 3600),
  /** Os arquivos que apareceram na pasta de saída (os frames e os AOVs). */
  files: z.array(OutputFileReport).max(10_000).default([]),
  /** Só na tarefa de probe: o JSON do `probe.py`. */
  probe: ProbeResult.optional(),
  /** Os tempos de cada frame lidos do log (0.8.0). O servidor guarda na tentativa; o de antes ignora. */
  timings: TaskTimings.optional(),
});
export type CompleteRequest = z.infer<typeof CompleteRequest>;
export type CompleteRequestInput = z.input<typeof CompleteRequest>;

export const CompleteResponse = z.object({ ok: z.literal(true) });
export type CompleteResponse = z.infer<typeof CompleteResponse>;

// ─────────────────────────────── fail ───────────────────────────────

/** O fim do log que o servidor guarda (~8 KB). O agente pode mandar até 64 KB: o resto é cortado. */
export const LOG_TAIL_BYTES = 8192;

export const FailRequest = z.object({
  /** A frase do erro (a última linha útil do log, o código de saída). */
  error: z.string().trim().min(1).max(4000),
  logTail: z.string().max(65_536).nullable().default(null),
  framesDone: z.number().int().min(0).max(MAX_FRAMES).default(0),
});
export type FailRequest = z.infer<typeof FailRequest>;
export type FailRequestInput = z.input<typeof FailRequest>;

/** `final`: foi a terceira falha, e a tarefa ficou FAILED. */
export const FailResponse = z.object({ ok: z.literal(true), final: z.boolean() });
export type FailResponse = z.infer<typeof FailResponse>;

// ─────────────────────────────── release ───────────────────────────────

/**
 * O agente vai parar (Ctrl-C, o serviço desligando) e devolve a tarefa que segura: ela volta para a
 * fila como LOST — não conta falha, porque a cena não teve culpa — sem esperar o aluguel vencer. O
 * corpo é `{}`. Tarefa que não é mais da máquina: `409`, e nada muda.
 *
 * `no-space` (0.12.0): a cena não coube no disco da máquina, nem depois de o agente apagar o cache
 * sem uso. Volta do mesmo jeito, e a linha do tempo do job diz qual máquina e quanto faltava
 * (`detail`, "needs 28.4 GB, 8.1 GB free"). O agente de antes manda `{}`: é `stopping`.
 *
 * `node-error` (09/11/2026): a MÁQUINA falhou, e não a cena (o driver, a memória da placa — uma linha do
 * `node_error` da receita). Volta sem contar falha, e a linha do tempo diz o erro (`detail`).
 *
 * `no-license` (15/12/2026): o C4D da máquina está sem a licença da Maxon ("Invalid License", "License
 * needs activation"). Volta sem contar falha, a linha do tempo diz a linha do C4D (`detail`), os admins
 * recebem um email (`health-alerts.ts`), e o agente tenta pegar uma licença livre antes de pedir de novo.
 */
export const RELEASE_REASONS = ['stopping', 'no-space', 'node-error', 'no-license'] as const;
export const ReleaseRequest = z.object({
  reason: z.enum(RELEASE_REASONS).default('stopping'),
  detail: z.string().trim().min(1).max(200).optional(),
});
export type ReleaseRequest = z.infer<typeof ReleaseRequest>;
export type ReleaseRequestInput = z.input<typeof ReleaseRequest>;

export const ReleaseResponse = z.object({ ok: z.literal(true) });
export type ReleaseResponse = z.infer<typeof ReleaseResponse>;

// ─────────────────────────────── yield ───────────────────────────────

/**
 * A máquina cedeu no fim de um frame (marco 5): o C4D renderiza em ordem, então os frames feitos
 * são os `framesDone` PRIMEIROS da tarefa, e os arquivos são só deles (já no R2, como no
 * `complete`). O servidor corta a tarefa: com 0 feitos, ela volta inteira para a fila; com alguns,
 * fica DONE só com eles e o resto vira uma tarefa nova na fila; com todos, é um `complete`. A
 * tentativa fecha como YIELDED, que não conta falha. Tarefa que não é mais da máquina: `409`.
 */
export const YieldRequest = z.object({
  framesDone: z.number().int().min(0).max(MAX_FRAMES),
  /** O tempo do render até ceder, em segundos. */
  renderSeconds: z.number().min(0).max(30 * 24 * 3600),
  /** Os arquivos dos frames feitos (cada um com o frame; arquivo sem frame não entra). */
  files: z.array(OutputFileReport).max(10_000).default([]),
});
export type YieldRequest = z.infer<typeof YieldRequest>;
export type YieldRequestInput = z.input<typeof YieldRequest>;

/** `kept`: os frames que ficaram feitos; `requeued`: os que voltaram para a fila. */
export const YieldResponse = z.object({ ok: z.literal(true), kept: z.number().int().min(0), requeued: z.number().int().min(0) });
export type YieldResponse = z.infer<typeof YieldResponse>;

// ─────────────────────────────── status (marco 9) ───────────────────────────────

/** Uma placa, pelo `nvidia-smi`. Cada número que a placa não disse é `null`. */
export const GpuTelemetry = z.object({
  index: z.number().int().min(0).max(63),
  name: z.string().max(255),
  tempC: z.number().min(-50).max(200).nullable(),
  utilPct: z.number().min(0).max(100).nullable(),
  memUsedMB: z.number().min(0).max(10_000_000).nullable(),
  memTotalMB: z.number().min(0).max(10_000_000).nullable(),
  powerW: z.number().min(0).max(10_000).nullable(),
  driver: z.string().max(64).nullable(),
});
export type GpuTelemetry = z.infer<typeof GpuTelemetry>;

/** O estado da máquina: as placas, a CPU, a memória, o disco da pasta de trabalho, há quanto tempo está ligada. */
export const MachineTelemetry = z.object({
  gpus: z.array(GpuTelemetry).max(64),
  cpu: z.object({
    model: z.string().max(255).nullable(),
    cores: z.number().int().min(0).max(4096),
    /** O uso desde o estado anterior (%), ou `null` no primeiro. */
    usagePct: z.number().min(0).max(100).nullable(),
    /**
     * A temperatura e o consumo do processador (15/10/2026), do LibreHardwareMonitor que roda na torre
     * (`http://127.0.0.1:8085/data.json`). Sem ele (o Mac, a VM, o agente de antes), ausentes ou `null`.
     */
    tempC: z.number().min(-50).max(200).nullable().optional(),
    powerW: z.number().min(0).max(10_000).nullable().optional(),
  }),
  memory: z.object({ totalMB: z.number().min(0), freeMB: z.number().min(0) }),
  disk: z.object({ path: z.string().max(1024), totalBytes: z.number().min(0).nullable(), freeBytes: z.number().min(0).nullable() }),
  uptimeSeconds: z.number().min(0).nullable(),
});
export type MachineTelemetry = z.infer<typeof MachineTelemetry>;

/** O máximo do fim do log do agente que vai para o painel ("Show agent log"). */
export const AGENT_LOG_BYTES = 200_000;

/**
 * O estado da máquina (marco 9), a cada 30 s, renderizando ou não. Junto: o fim do log do agente, quando
 * o admin pediu (`sendLog`), e o "Clean cache" atendido (o pedido e quanto liberou).
 */
export const StatusRequest = z.object({
  telemetry: MachineTelemetry,
  log: z.string().max(AGENT_LOG_BYTES).nullable().optional(),
  cleaned: z.object({ requestedAt: z.iso.datetime(), freedBytes: z.number().min(0) }).nullable().optional(),
  /**
   * A máquina da nuvem devolveu a licença da Maxon (marco 11, o "Shut down"): `ok`, ou a frase do que deu
   * errado. Vai no último estado, antes de o agente sair.
   */
  released: z.object({ ok: z.boolean(), message: z.string().max(500).nullable() }).nullable().optional(),
});
export type StatusRequest = z.infer<typeof StatusRequest>;
export type StatusRequestInput = z.input<typeof StatusRequest>;

/**
 * O que o admin pediu para a máquina: `update` (o "Update agent"), `restart` (o "Restart machine": para
 * na hora e reinicia o computador), `clean` (o "Clean cache": a hora do pedido, que o agente devolve no
 * `cleaned`), `sendLog` (mandar o fim do log no próximo estado) e `release` (o "Shut down" da nuvem).
 */
export const StatusResponse = z.object({
  update: z.boolean().default(false),
  restart: z.boolean().default(false),
  clean: z.iso.datetime().nullable().default(null),
  sendLog: z.boolean().default(false),
  /**
   * "Shut down" da máquina da nuvem (marco 11): o agente para tudo na hora (o frame no meio volta para a
   * fila), devolve a licença da Maxon, conta no `released` e sai (código 76, que o serviço não religa).
   */
  release: z.boolean().default(false),
});
export type StatusResponse = z.infer<typeof StatusResponse>;

// ─────────────────────────────── frames (0.7.0) ───────────────────────────────

/** Quantos arquivos um frame registra de uma vez (a imagem principal e os AOVs dele). */
export const FRAME_FILES_MAX = 500;

/**
 * UM FRAME TERMINOU (os frames ao vivo, 0.7.0): os arquivos dele já estão no R2 (pelos links de
 * `upload-urls`), e o servidor registra cada um (`OutputFile`, a chave tem que ser a deste nome neste
 * job) e conta o frame na tarefa (`framesSaved`, `framesDone`) — o painel mostra na hora.
 *
 *   - Só para a tarefa de render que a máquina segura (senão `409 TASK_NOT_HELD`).
 *   - EM ORDEM: o frame é o próximo da tarefa ou um que já foi registrado (mandar de novo troca os
 *     arquivos pelo nome, sem duplicar). Pular um frame é `409 FRAME_OUT_OF_ORDER`: os registrados são
 *     sempre os primeiros da tarefa, e é isso que deixa cortar a tarefa neles.
 *   - Frame que não é da tarefa, ou chave que não é a deste nome: `422`, e nada muda.
 */
export const FrameRequest = z.object({
  frame: z.number().int(),
  /**
   * O tempo do frame (marco 8), lido do log do C4D (`agent/timings.ts`): do começo dele ao começo do
   * seguinte, e só o Redshift. Ausente ou nulo: o agente ainda não sabe (o frame terminou pelos arquivos
   * parados) — o `complete` traz depois. O agente de antes não manda.
   */
  seconds: z.number().min(0).max(30 * 24 * 3600).nullable().optional(),
  redshiftSeconds: z.number().min(0).max(30 * 24 * 3600).nullable().optional(),
  files: z
    .array(
      z.object({
        name: OutputName,
        bytes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
        /** Onde o arquivo ficou no R2 (`frames/job-12/<name>`): o frame só é registrado depois de subir. */
        key: z.string().min(1).max(1024),
      }),
    )
    .min(1)
    .max(FRAME_FILES_MAX),
});
export type FrameRequest = z.infer<typeof FrameRequest>;
export type FrameRequestInput = z.input<typeof FrameRequest>;

/** `framesSaved`: quantos frames do começo da tarefa já estão registrados. */
export const FrameResponse = z.object({ ok: z.literal(true), framesSaved: z.number().int().min(0) });
export type FrameResponse = z.infer<typeof FrameResponse>;

// ─────────────────────────────── upload-urls ───────────────────────────────

/**
 * Os links para subir as saídas de UMA tarefa, que a máquina segura: um PUT por arquivo, com o
 * tamanho exato na assinatura, válido por `OUTPUT_URL_SECONDS`. Até `UPLOAD_URLS_BATCH` por pedido.
 * Tarefa que não é mais da máquina: `409` (`TASK_NOT_HELD`). Servidor sem bucket: `409`
 * (`UPLOADS_OFF`).
 */
export const UploadUrlsRequest = z.object({
  files: z
    .array(z.object({ name: OutputName, bytes: z.number().int().min(0).max(MAX_OUTPUT_BYTES) }))
    .min(1)
    .max(UPLOAD_URLS_BATCH),
});
export type UploadUrlsRequest = z.infer<typeof UploadUrlsRequest>;

export const UploadUrlsResponse = z.object({
  files: z.array(z.object({ name: z.string(), key: z.string(), url: z.string(), contentType: z.string() })),
  expiresInSeconds: z.number().int().positive(),
});
export type UploadUrlsResponse = z.infer<typeof UploadUrlsResponse>;

// ─────────────────────────────── Os testes de receita (21/12/2026) ───────────────────────────────

/** O maior tempo de um teste (o render de 1 frame). */
export const MAX_TEST_MINUTES = 180;
/** O fim do log do teste que volta para o servidor (e para o Claude). */
export const TEST_LOG_BYTES = 32_768;
/** A imagem do teste que sobe para a miniatura: até 200 MB, PNG ou JPEG. */
export const MAX_TEST_PREVIEW_BYTES = 200 * 1024 ** 2;

/**
 * Um teste de receita (o `test_recipe` do MCP), para a pista 0 da máquina que o admin escolheu. A receita vem
 * inteira (o YAML ainda pode não estar salvo). `scene`: a cena de um job, para renderizar `frame`; `null`: o
 * agente só procura o programa.
 */
export const ClaimedTest = z.object({
  id: z.string(),
  yaml: z.string().max(200_000),
  scene: z
    .object({
      /** O número do job de onde vem a cena (o cache do agente é por cena, não por job). */
      jobNumber: z.number().int().positive(),
      file: z.string(),
      key: z.string().nullable(),
      bytes: z.number().int().min(0).nullable(),
      hash: z.string().nullable(),
      url: z.string().nullable(),
    })
    .nullable(),
  frame: z.number().int().nullable(),
  take: z.string().nullable(),
  timeoutMinutes: z.number().int().min(1).max(MAX_TEST_MINUTES),
});
export type ClaimedTest = z.infer<typeof ClaimedTest>;

export const TestClaimResponse = z.object({ test: ClaimedTest.nullable() });
export type TestClaimResponse = z.infer<typeof TestClaimResponse>;

const Lines = z.array(z.string().max(1000)).max(20);

/** O render do teste: o comando exato, como saiu e quanto levou. */
export const TestStep = z.object({
  command: z.array(z.string().max(4000)).max(200),
  env: z.record(z.string(), z.string().max(4000)).default({}),
  exitCode: z.number().int().nullable(),
  signal: z.string().max(40).nullable(),
  seconds: z.number().min(0),
  /** Por que o agente parou o programa (`timeout`, `fatal`, `stopping`), ou `null`. */
  stoppedBecause: z.string().max(40).nullable(),
});
export type TestStep = z.infer<typeof TestStep>;

/**
 * O que o agente achou. `passed`: a receita é válida, o programa foi achado e, com cena, o render saiu bem
 * (código 0, sem linha de erro, o `frame_done` bateu e há imagem). `reason`: a frase do que deu errado.
 */
export const RecipeTestResult = z.object({
  passed: z.boolean(),
  reason: z.string().max(2000),
  /** Os erros da conferência do YAML (a receita não roda). */
  recipeErrors: z.array(z.string().max(1000)).max(50).default([]),
  detect: z.object({
    found: z.boolean(),
    exe: z.string().max(2000).nullable(),
    version: z.string().max(64).nullable(),
    /** Onde o agente procurou, em ordem. */
    looked: z.array(z.string().max(2000)).max(40).default([]),
    note: z.string().max(2000).nullable().default(null),
  }),
  render: TestStep.nullable().default(null),
  /** As linhas que bateram com cada padrão do `log:` (as primeiras de cada). */
  matches: z
    .object({
      frameStarted: Lines.default([]),
      progress: z.object({ count: z.number().int().min(0), last: z.string().max(1000).nullable() }).default({ count: 0, last: null }),
      frameDone: Lines.default([]),
      error: Lines.default([]),
      warning: Lines.default([]),
      noLicense: Lines.default([]),
      nodeError: Lines.default([]),
    })
    .default({ frameStarted: [], progress: { count: 0, last: null }, frameDone: [], error: [], warning: [], noLicense: [], nodeError: [] }),
  /** Os arquivos que o render deixou; `expected`: o `outputs` da receita com as lacunas cheias; `matched`: quantos batem. */
  outputs: z
    .object({
      files: z.array(z.object({ name: z.string().max(1024), bytes: z.number().int().min(0) })).max(200),
      expected: z.string().max(2000).nullable(),
      matched: z.number().int().min(0),
    })
    .default({ files: [], expected: null, matched: 0 }),
  logTail: z.string().max(TEST_LOG_BYTES * 2).default(''),
});
export type RecipeTestResult = z.infer<typeof RecipeTestResult>;
export type RecipeTestResultInput = z.input<typeof RecipeTestResult>;

export const TestCompleteRequest = z.object({ result: RecipeTestResult });
export type TestCompleteRequestInput = z.input<typeof TestCompleteRequest>;
export const TestCompleteResponse = z.object({ ok: z.literal(true) });
export type TestCompleteResponse = z.infer<typeof TestCompleteResponse>;

/** O link (PUT) para subir a imagem do teste (a miniatura). Só PNG ou JPEG. */
export const TestPreviewUrlRequest = z.object({
  name: z.string().trim().min(1).max(255).regex(/\.(png|jpe?g)$/iu, 'Only a PNG or JPEG becomes a preview.'),
  bytes: z.number().int().min(1).max(MAX_TEST_PREVIEW_BYTES),
});
export type TestPreviewUrlRequest = z.infer<typeof TestPreviewUrlRequest>;
export const TestPreviewUrlResponse = z.object({ url: z.string(), contentType: z.string() });
export type TestPreviewUrlResponse = z.infer<typeof TestPreviewUrlResponse>;

// ─────────────────────────────── Erros ───────────────────────────────

/**
 * O corpo de qualquer resposta de erro (o `ErrorBody` de `src/lib/errors.ts`). `409` com
 * `details.reason = 'TASK_NOT_HELD'`: a tarefa não é mais desta máquina, e nada mudou.
 */
export const AgentErrorBody = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    hint: z.string().optional(),
    details: z.record(z.string(), z.unknown()).optional(),
  }),
});
export type AgentErrorBody = z.infer<typeof AgentErrorBody>;
