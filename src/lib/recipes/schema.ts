/**
 * A RECEITA DE UM RENDERIZADOR (20/12/2026, notas internas) — o formato.
 *
 * Uma receita é um arquivo YAML pequeno que diz ao Rende como achar um programa de render numa máquina,
 * como renderizar um frame e como ler o log. O código fica só nos ADAPTADORES (`c4d`, `blender`,
 * `command`); o resto mora aqui, em texto, para qualquer pessoa (ou o Claude, pelo MCP) escrever.
 *
 * Este arquivo é o esquema e só o esquema: os campos, os tipos e as lacunas que cada campo aceita. As
 * regras que cruzam campos (o adaptador `command` precisa de `render.command`, o padrão do log compila, a
 * lacuna existe) ficam em `validate.ts`, que devolve frases que o artista e o modelo entendem.
 *
 * As mensagens são em inglês (a interface e o MCP são em inglês); os comentários, em português.
 */

import { z } from 'zod';

/** Os adaptadores que existem no agente. Um adaptador novo é código; uma receita nova, não. */
export const ADAPTERS = ['c4d', 'blender', 'command'] as const;
export type RecipeAdapter = (typeof ADAPTERS)[number];

/** Os sistemas das máquinas (os mesmos do agente, `agent/config.ts`). */
export const PLATFORMS = ['linux', 'win32', 'darwin'] as const;

/**
 * AS LACUNAS: o agente troca cada `{nome}` pelo valor na hora de rodar. `{{` e `}}` viram `{` e `}`.
 *
 *   exe        o executável achado pelo `detect` (no `c4d`, o `Commandline`)
 *   scene      o arquivo da cena, já baixado
 *   frame      o frame desta tarefa (o primeiro, quando ela tem vários)
 *   start end step   os frames desta tarefa (para o programa que renderiza um intervalo de uma vez)
 *   take       o take escolhido (vazio quando não tem)
 *   out_dir    a pasta onde os frames do job devem cair
 *   out_base   o começo do nome dos arquivos (`<cena>_` ou `<cena>_<take>`), o mesmo do Redshift
 *   work_dir   uma pasta só desta tarefa, apagada no fim
 *   gpu        uma placa da pista (só no `render.gpu_args`, repetido por placa)
 *   gpus       as placas da pista, "0,1" (para `CUDA_VISIBLE_DEVICES`)
 *   c4d_dir    a pasta do Cinema 4D da máquina
 *   c4dpy      o `c4dpy` da máquina
 */
export const PLACEHOLDERS = [
  'exe',
  'scene',
  'frame',
  'start',
  'end',
  'step',
  'take',
  'out_dir',
  'out_base',
  'work_dir',
  'gpu',
  'gpus',
  'c4d_dir',
  'c4dpy',
] as const;
export type Placeholder = (typeof PLACEHOLDERS)[number];

/** Uma extensão de cena: `.blend`, `.usd`, `.hip` (minúscula, com o ponto). */
export const SCENE_EXTENSION = /^\.[a-z0-9]{1,10}$/u;

/** A cena de cada adaptador que sabe ler a cena (o probe): o `c4d` lê o `.c4d`, o `blender` lê o `.blend`. */
export const ADAPTER_SCENES: Readonly<Record<RecipeAdapter, readonly string[]>> = { c4d: ['.c4d'], blender: ['.blend'], command: [] };

/** As extensões que o Rende sabe ler (o probe de cada adaptador): as outras cenas entram sem a leitura. */
export const READABLE_SCENES: readonly string[] = ['.c4d', '.blend'];

/**
 * As cenas da receita: o `scene` dela, ou o do adaptador. A receita `command` de antes do campo só
 * renderizava `.c4d`, a única cena que existia: vale o `.c4d` (a conferência pede o `scene` nas novas).
 */
export function sceneExtensionsOf(recipe: Pick<Recipe, 'scene' | 'adapter'>): readonly string[] {
  return recipe.scene ?? (recipe.adapter === 'command' ? ['.c4d'] : ADAPTER_SCENES[recipe.adapter]);
}

/** Um id de receita: letras minúsculas, números e hífen (`blender-cycles`). */
export const RECIPE_ID = /^[a-z0-9][a-z0-9-]{1,39}$/u;
/** O id de uma receita numa entrada (o job, o MCP). */
export const RecipeId = z.string().trim().regex(RECIPE_ID, 'A renderer is a recipe id, like "c4d-redshift".');

const text = (max: number) => z.string().trim().min(1).max(max);
/** Um argumento de comando: um texto (nunca um shell inteiro). */
const arg = z.string().max(500);
/**
 * Um comando: a lista dos argumentos. Um item pode ser um GRUPO (uma lista dentro da lista), que só entra
 * quando nenhuma lacuna dele fica vazia: `["--take", "{take}"]` some quando o job não tem take.
 */
const command = z.array(z.union([arg, z.array(arg).min(1).max(10)])).min(1).max(80);
/** Uma linha do log, por trecho de texto (como no Deadline): sem regex, sem surpresa com `.` e `(`. */
const markers = z.array(text(200)).max(40);
/** Um padrão do log, em expressão regular (o grupo pega o número). */
const pattern = text(300);

const executables = z.strictObject({
  linux: z.array(text(500)).min(1).max(20).optional(),
  win32: z.array(text(500)).min(1).max(20).optional(),
  darwin: z.array(text(500)).min(1).max(20).optional(),
});

export const recipeSchema = z.strictObject({
  /** O nome curto e fixo da receita. Não muda nunca: os jobs guardam por ele. */
  id: z.string().regex(RECIPE_ID, 'Use lowercase letters, numbers and hyphens, 2 to 40 characters, like "blender-cycles".'),
  /** O nome que aparece na tela. */
  name: text(80),
  /** A versão da receita: sobe 1 a cada mudança. O job lembra a versão em que nasceu. */
  version: z.number().int().min(1).max(100_000),
  adapter: z.enum(ADAPTERS),
  description: text(1000).optional(),

  /**
   * As cenas que a receita renderiza, pela extensão (`[".blend"]`, 21/12/2026, etapa 5). O envio aceita o
   * arquivo e escolhe a receita por ela. Sem o campo: o do adaptador (`c4d` → `.c4d`, `blender` → `.blend`);
   * o `command` precisa dizer.
   */
  scene: z.array(z.string().regex(SCENE_EXTENSION, 'Use a file extension with the dot, in lowercase, like ".blend".')).min(1).max(10).optional(),

  /** Como o agente sabe que a máquina tem este renderizador. */
  detect: z
    .strictObject({
      /** Os caminhos a tentar, em ordem, por sistema. Um nome sem `/` é procurado no PATH. */
      executable: executables.optional(),
      /** De onde sai a versão. Sem nada: a máquina roda a receita sem dizer a versão. */
      version: z
        .strictObject({
          /** Um comando que escreve a versão (`["{exe}", "--version"]`), com o `match`. */
          command: command.optional(),
          /** O padrão da versão na saída do `command`; o primeiro grupo é a versão. */
          match: pattern.optional(),
          /** Uma variável de ambiente com a versão (a VM da nuvem sabe a que instalou). */
          env: z.string().regex(/^[A-Z_][A-Z0-9_]*$/u, 'Use an environment variable name, like RENDE_REDSHIFT_VERSION.').optional(),
          /** O padrão da versão no log do render (vale sobre os outros: é o que de fato renderizou). */
          log: pattern.optional(),
          /** O primeiro frame prende o job nesta versão: as máquinas com outra não pegam frame dele. */
          pin: z.boolean().optional(),
        })
        .optional(),
    })
    .default({}),

  /** Como renderizar UM frame. */
  render: z.strictObject({
    /** O comando, uma lista de argumentos. No adaptador `c4d` não vai: o adaptador monta o `Commandline`. */
    command: command.optional(),
    /** Só no `c4d`: argumentos a mais no fim do `Commandline`. */
    extra_args: z.array(arg).max(40).optional(),
    /** Os argumentos de UMA placa (`["-redshift-gpu", "{gpu}"]`), repetidos para cada placa da pista. */
    gpu_args: z.array(arg).min(1).max(10).optional(),
    /** Variáveis de ambiente do processo (`CUDA_VISIBLE_DEVICES: "{gpus}"`). */
    env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/u), z.string().max(500)).optional(),
  }),

  /** O que cada linha do log quer dizer. Cada linha é lida sem os espaços das pontas. */
  log: z.strictObject({
    /** Um frame começou; o primeiro grupo é o número. Conta como sinal de vida. */
    frame_started: pattern.optional(),
    /** O percentual do frame: um grupo (`Progress: (\d+)%`) ou dois, feito e total (`Sample (\d+)/(\d+)`). */
    progress: pattern.optional(),
    /** O frame terminou bem. Um grupo opcional pega os segundos. */
    frame_done: pattern,
    /** Trechos que derrubam o render na hora: a tarefa falha com a linha. */
    error: markers.optional(),
    /** Trechos que só avisam (textura faltando): aparecem no job, o render segue. */
    warning: markers.optional(),
    /** Trechos que dizem que a MÁQUINA está sem licença: a tarefa volta sem contar falha. */
    no_license: markers.optional(),
    /** Trechos que dizem que a MÁQUINA falhou (driver, memória da placa): volta sem contar falha. */
    node_error: markers.optional(),
  }),

  /** Os arquivos que o frame gera, com `*` (`{out_dir}/{out_base}*.png`). No `c4d`, o adaptador sabe. */
  outputs: text(500).optional(),

  /** A licença. Hoje só a da Maxon, que o adaptador `c4d` sabe pegar e devolver (`mx1`). */
  license: z.strictObject({ kind: z.literal('maxon') }).optional(),

  /** Como instalar numa VM Linux da nuvem (roda como root). Sem isto, a receita não aparece na nuvem. */
  install: z
    .strictObject({
      /** O script bash, ou `builtin:<nome>` para um script que vem com o Rende. */
      linux: text(20_000).optional(),
    })
    .optional(),
});

export type Recipe = z.infer<typeof recipeSchema>;
