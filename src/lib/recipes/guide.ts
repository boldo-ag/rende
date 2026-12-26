/**
 * O GUIA DAS RECEITAS (21/12/2026, etapa 4 de notas internas): o texto que o `recipe_guide` do MCP
 * devolve. É ele que ensina o Claude da pessoa a montar, testar e salvar um renderizador. O Rende não tem IA
 * dentro: quem pensa é o Claude de quem usa.
 *
 * Em inglês (o MCP é em inglês) e para um modelo ler: o formato, as lacunas, o caminho (validar → testar →
 * salvar → ligar) e as dicas de cada programa. As lacunas saem de `PLACEHOLDERS`, para nunca divergir.
 */

import { ADAPTERS, PLACEHOLDERS } from './schema';

const PLACEHOLDER_HELP: Readonly<Record<(typeof PLACEHOLDERS)[number], string>> = {
  exe: 'the program found by detect (with the c4d adapter, the Cinema 4D Commandline)',
  scene: 'the scene file, already downloaded to the machine',
  frame: 'the frame of this task (the first one, when the task has several)',
  start: 'the first frame of this task',
  end: 'the last frame of this task',
  step: 'the frame step (usually 1)',
  take: 'the take (or, in Blender, the scene inside the .blend); empty when the job has none',
  out_dir: 'the folder where the frames must land',
  out_base: 'the start of every file name, like "SCENE_" (the frame number and extension follow)',
  work_dir: 'a folder only for this task, deleted at the end',
  gpu: 'one GPU index of the render lane (only in render.gpu_args, repeated per GPU)',
  gpus: 'the GPU indexes of the render lane, like "0,1" (for CUDA_VISIBLE_DEVICES)',
  c4d_dir: 'the Cinema 4D folder of the machine',
  c4dpy: 'the c4dpy of the machine',
};

export function recipeGuide(existing: readonly { readonly id: string; readonly name: string; readonly adapter: string; readonly access: string }[]): string {
  const placeholders = PLACEHOLDERS.map((name) => `- {${name}}: ${PLACEHOLDER_HELP[name]}`).join('\n');
  const recipes = existing.length === 0 ? '(none yet)' : existing.map((recipe) => `- ${recipe.id}: ${recipe.name} (adapter ${recipe.adapter}, ${recipe.access})`).join('\n');
  return `# Rende renderer recipes

A recipe is a small YAML file that teaches the Rende render farm a renderer: how to find the program on a
machine, how to render ONE frame, and how to read its log. The Rende has no AI inside: you (Claude) write the
recipe with the person, test it on a real machine, and save it. Recipes run commands on the farm machines, so
only admins test, save and turn them on.

## The way to build one

1. Ask what to render (program, version, GPU or CPU) and on which machine. list_machines shows the machines.
2. Read the recipes that exist (get_recipe c4d-redshift, blender-cycles) and start from the closest one.
3. Write the YAML and call validate_recipe until ok is true. Read the warnings too.
4. Call test_recipe with the YAML, the machine and a job whose scene this program opens (job and frame). Without a
   job, the test only looks for the program. The machine takes the test between two tasks. No job has a scene
   of this kind yet (the first Blender recipe)? Save the recipe (it is saved OFF), set_recipe_access ADMINS, and
   ask an admin to upload one scene in New job: it stays a draft, and its job number is the one to test with.
5. Call test_result with the id (every minute or so) until the status is PASSED, FAILED or EXPIRED. Read
   result.reason, detect, render.command, matches and logTail. FAILED: fix the recipe, raise nothing, test again.
   PASSED: show the person the picture of the frame.
6. Call save_recipe with the SAME text that passed. A new recipe is saved OFF. A new version of a recipe that is
   on needs a test that PASSED with that exact text and rendered a frame (in the last 7 days).
7. Call set_recipe_access: ADMINS to try it on real jobs, EVERYONE when it is good, OFF to stop it. Each machine
   also has a switch per renderer on its page (Machines › name).

The recipes on this farm:
${recipes}

## The format

\`\`\`yaml
id: blender-cycles          # fixed forever: jobs keep it. lowercase, numbers, hyphens
name: Blender + Cycles      # what the panel shows
version: 1                  # raise by 1 on every change; a saved version never changes
adapter: blender            # ${ADAPTERS.join(' | ')}
scene: [".blend"]           # the scene files it renders; REQUIRED with adapter command. The upload takes these
description: Optional text.

detect:                     # how the agent finds the program on a machine
  executable:               # paths to try in order, per system; a name without / is looked up in PATH
    linux: ["/opt/blender/blender", "blender"]
    win32: ["C:/Program Files/Blender Foundation/Blender 4.3/blender.exe"]
    darwin: ["/Applications/Blender.app/Contents/MacOS/Blender"]
  version:
    command: ["{exe}", "--version"]
    match: '^Blender (\\d+\\.\\d+\\.\\d+)'   # the first group is the version
    pin: true               # a job never mixes two versions of the program

render:                     # ONE frame (or the task's frames, with {start} {end})
  command: ["{exe}", "--background", "{scene}", "--render-output", "{out_dir}/{out_base}####",
            "--render-frame", "{frame}"]
  env:
    CUDA_VISIBLE_DEVICES: "{gpus}"

log:                        # each line of the program's output, without the spaces at the ends
  frame_started: '^Fra:(\\d+) '            # regex; group 1 is the frame number
  progress: 'Sample (\\d+)/(\\d+)'          # regex; one group (percent) or two (done and total)
  frame_done: '^Saved: '                    # regex; REQUIRED: the frame finished well
  error: ['Error: ', 'CUDA error']          # plain text pieces: the render stops and the task fails
  warning: ['Warning: ']                    # plain text pieces: shown on the job, the render goes on
  no_license: ['License error']             # the machine has no license: the task goes back without a failure
  node_error: ['out of memory']             # the machine failed (driver, GPU memory): back without a failure

outputs: "{out_dir}/{out_base}*.png"         # the files a frame makes, with *

install:                    # optional: how to install on a new Linux cloud machine (runs as root, up to 12 minutes).
                            # With it, the renderer shows up in Add machine > Cloud and turn_on_cloud_machine. In
                            # the end the program must be in one of the detect.executable.linux places
  linux: |
    set -e
    wget -q https://example.com/program.tar.xz -O /tmp/p.tar.xz
    mkdir -p /opt/program && tar -xf /tmp/p.tar.xz -C /opt/program --strip-components=1
\`\`\`

## The placeholders

${placeholders}

A command is ALWAYS a list of arguments, never one shell string: scene names, takes and folders come from
artists and must never become shell code. A list inside the list is a GROUP, left out when any placeholder in it
is empty: \`["--take", "{take}"]\` disappears when the job has no take. \`{{\` and \`}}\` are a literal { and }.

## The adapters

- c4d: Cinema 4D. The Rende builds the Commandline itself (license, take, frame, output, multipass). The recipe
  has no render.command, only render.extra_args and render.gpu_args (repeated per GPU, like
  ["-redshift-gpu", "{gpu}"]), plus the log lines. The probe reads frames and takes from the scene.
- blender: Blender. render.command is required and starts with {exe}. The probe reads the .blend with the Blender
  the recipe found (frames, resolution, the scenes inside the .blend as takes, missing images and libraries), so
  the person does not type the frames. scene is .blend (leave it out).
- command: any command line renderer. render.command is required and starts with {exe}. scene is required: the
  file extensions it renders (like [".usd", ".usda"]). There is no probe for those scenes: the person types the
  frames.

## Scenes and renderers

The upload takes a .zip or a scene file whose extension a renderer on the farm renders (scene). A new job gets
the first renderer the person can use that renders that extension (Redshift for .c4d); the form only offers the
renderers that render it. A machine reads a .blend scene only when it found a recipe with adapter blender.

## What the test tells you

- detect: found, exe (the path it used), version, looked (every place it tried). Not found: fix
  detect.executable for that machine's system (list_machines says the OS) or install the program there.
- render.command: the exact arguments it ran, with the placeholders filled. Check them first.
- matches: which log lines matched frame_started, progress, frame_done, error, warning, no_license and
  node_error. frame_done empty with a picture means the frame_done regex is wrong. A line in error that is not a
  real error means the piece of text is too broad.
- outputs: the files the render left, the outputs pattern filled in (expected) and how many match it.
- logTail: the end of the program's output. reason: the one sentence of what went wrong.

## Tips per program

- Blender: --background (-b) before the scene; ["--scene", "{take}"] as a group; --render-output with #### for
  the frame number; --render-frame (-f) after the output options (or -s {start} -e {end} -j {step} -a for the
  task's frames); Cycles on NVIDIA: "--", "--cycles-device", "OPTIX" at the very end. Each status line is
  "Fra:N … | Sample x/y" (frame_started and progress on the same line is fine); a saved frame prints
  "Saved: '<path>'". Use CUDA_VISIBLE_DEVICES with {gpus} to give each lane its GPUs. Python in the .blend
  (drivers) does not run unless the command has --enable-autoexec: add it only if the studio trusts its scenes.
- Houdini (husk, USD): ["{exe}", "--frame", "{frame}", "--frame-count", "1", "--output",
  "{out_dir}/{out_base}$F4.exr", "{scene}"]. Karma XPU needs a GPU; the license comes from the Houdini license
  server (add its error text to no_license).
- Arnold (kick): ["{exe}", "-i", "{scene}", "-frame", "{frame}", "-o", "{out_dir}/{out_base}{frame}.exr",
  "-dw", "-dp"]. GPU: add "-device", "gpu".
- V-Ray Standalone: ["{exe}", "-sceneFile={scene}", "-frames={frame}", "-imgFile={out_dir}/{out_base}.png",
  "-display=0", "-verboseLevel=3"].
- Cinema 4D with another engine: adapter c4d; copy c4d-redshift and change gpu_args, extra_args and the log.
- Ask the person for one line of their program's log when a frame finishes and when it fails: frame_done and
  error come from there.
`;
}
