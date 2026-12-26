'use client';

/**
 * O ESTADO DA TELA "NEW JOB" (marco 4): soltar a cena, ver o thumb, subir, acompanhar o probe e
 * mandar ("Render"). Quem faz cada passo mora em `src/lib`: ler o arquivo (`client/scene-file.ts`),
 * subir (`client/upload.ts`), as regras do formulário (`jobs/draft-rules.ts`). Aqui só se costura.
 *
 *   empty → reading (o índice do zip e o preview) → uploading (o thumb já está na tela)
 *         → uploaded (o job nasceu em DRAFT e a análise começou sozinha; a URL vira
 *           `/jobs/new?draft=12`, e o rascunho é pedido a cada 2 s até a análise acabar)
 *         → "Render 331 frames" (só depois da análise, com a quantidade à vista) → `/jobs/12`
 *
 * Aberta com `?draft=12` (o rascunho que já existe), a tela começa em `uploaded`.
 *
 * CANCELAR (21/10/2026), para quem subiu o arquivo errado não esperar: "Cancel
 * upload" para o envio na hora (o `AbortController` do `uploadScene`, que apaga o multipart e o thumb no
 * R2) e a tela volta ao "Drop the scene here". O mesmo botão, com o upload falho, vira "Choose another
 * file". Com todas as partes no R2 o botão some: o job está nascendo.
 */

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { getJobDraft, messageOf, sendJobDraft } from '@/lib/client/api';
import { readSceneFile, type SceneFileReading } from '@/lib/client/scene-file';
import { uploadScene, type SceneUploadHandle, type UploadProgress } from '@/lib/client/upload';
import type { DraftView } from '@/lib/jobs/draft';
import { framesPlan, sendBlockReason, takesPlan, wholeNumber, type DraftForm } from '@/lib/jobs/draft-rules';
import { jobNameFromScene } from '@/lib/scenes/names';

export type UploadPhase = 'empty' | 'reading' | 'uploading' | 'uploaded' | 'failed';

export interface NewJobForm extends DraftForm {
  /** O take (`null`: o atual da cena). */
  readonly take: string | null;
  /**
   * Os takes marcados, quando a cena tem mais de um (22/10/2026): um job por take. Vazio: ainda não mexeram, e
   * vale o take atual.
   */
  readonly takes: readonly string[];
  /** O valor do `datetime-local` (vazio: sem prazo). */
  readonly deadline: string;
  /** Marco 10: o upscale depois do render — 0 (sem), 2 ou 4. */
  readonly upscale: 0 | 2 | 4;
  /** O renderizador (21/12/2026): o id da receita. */
  readonly renderer: string;
}

const POLL_MS = 2000;

const EMPTY_FORM: NewJobForm = { name: '', framesMode: 'scene', frames: '', take: null, takes: [], priority: '50', deadline: '', billing: null, upscale: 0, renderer: 'c4d-redshift' };

/** O link local do JPEG do preview (o navegador o mostra antes de qualquer coisa subir). */
function useObjectUrl(jpeg: Uint8Array | null): string | null {
  const url = useMemo(() => (jpeg === null ? null : URL.createObjectURL(new Blob([jpeg as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }))), [jpeg]);
  useEffect(() => () => (url === null ? undefined : URL.revokeObjectURL(url)), [url]);
  return url;
}

/** Pede o rascunho a cada 2 s enquanto o probe anda. */
function useDraftPolling(number: number | null, initial: DraftView | null): DraftView | null {
  const [draft, setDraft] = useState<DraftView | null>(initial);
  useEffect(() => {
    if (number === null) return undefined;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async (): Promise<void> => {
      try {
        const next = await getJobDraft(number);
        if (stopped) return;
        setDraft(next);
        if (next.sent || next.probe === 'done' || next.probe === 'failed') return;
      } catch {
        // A rede piscou: a próxima volta tenta de novo.
      }
      if (!stopped) timer = setTimeout(() => void tick(), POLL_MS);
    };
    timer = setTimeout(() => void tick(), initial === null ? 0 : POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [number, initial]);
  return draft;
}

export function useNewJob(initial: DraftView | null, priorityCeiling: number, sceneExtensions: readonly string[] = ['.c4d']) {
  const router = useRouter();
  const [phase, setPhase] = useState<UploadPhase>(initial === null ? 'empty' : 'uploaded');
  const [fileName, setFileName] = useState<string | null>(initial?.sceneFile ?? null);
  const [reading, setReading] = useState<SceneFileReading | null>(null);
  const [scene, setScene] = useState<string | null>(initial?.sceneFile ?? null);
  const [jpeg, setJpeg] = useState<Uint8Array | null>(null);
  const [progress, setProgress] = useState<UploadProgress>({ loaded: 0, total: 0 });
  const [error, setError] = useState<string | null>(null);
  const [number, setNumber] = useState<number | null>(initial?.number ?? null);
  const [rawForm, setForm] = useState<NewJobForm>(initial === null ? EMPTY_FORM : { ...EMPTY_FORM, name: initial.name });
  const [busy, setBusy] = useState(false);
  const draft = useDraftPolling(number, initial);
  // A receita e os frames que a cena pede (etapa 5): o seletor mostra a receita do rascunho (o Blender num
  // `.blend`) até a pessoa escolher outra que a cena aceita; a cena que o Rende não lê pede os frames digitados.
  const draftRecipe = draft?.recipe ?? null;
  const readsScene = draft?.readsScene ?? true;
  const offered = draft?.renderers;
  const form = useMemo<NewJobForm>(() => {
    const renderer = draftRecipe === null || offered?.some((choice) => choice.id === rawForm.renderer) === true ? rawForm.renderer : draftRecipe;
    const framesMode = readsScene ? rawForm.framesMode : 'custom';
    return renderer === rawForm.renderer && framesMode === rawForm.framesMode ? rawForm : { ...rawForm, renderer, framesMode };
  }, [draftRecipe, offered, rawForm, readsScene]);
  const localThumb = useObjectUrl(jpeg);

  // Fechar a aba no meio do upload pede confirmação ao navegador (o mesmo de outro app nosso).
  useEffect(() => {
    if (phase !== 'uploading' && phase !== 'reading') return undefined;
    const warn = (event: BeforeUnloadEvent): void => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [phase]);

  // O `finish` do upload lê o `.c4d` e o nome do MOMENTO em que as partes terminam.
  const live = useRef({ scene, name: form.name, nameTouched: initial !== null });
  useEffect(() => {
    live.current.scene = scene;
    live.current.name = form.name;
  }, [scene, form.name]);
  const handle = useRef<SceneUploadHandle | null>(null);
  const upload = useRef<AbortController | null>(null);

  const edit = useCallback((change: Partial<NewJobForm>) => {
    if (change.name !== undefined) live.current.nameTouched = true;
    setForm((current) => ({ ...current, ...change }));
  }, []);

  const pick = useCallback(async (file: File) => {
    setError(null);
    setFileName(file.name);
    setPhase('reading');
    let read: SceneFileReading;
    try {
      read = await readSceneFile(file, sceneExtensions);
    } catch (caught) {
      setPhase('empty');
      return setError(messageOf(caught));
    }
    const preview = await read.preview(read.defaultScene);
    setReading(read);
    setScene(read.defaultScene);
    live.current.scene = read.defaultScene;
    setJpeg(preview);
    if (!live.current.nameTouched) setForm((current) => ({ ...current, name: jobNameFromScene(read.defaultScene) }));
    setPhase('uploading');
    const abort = new AbortController();
    upload.current = abort;
    try {
      const job = await uploadScene(file, {
        thumb: preview,
        // Depois do "Cancel upload", nada deste envio mexe mais na tela (a próxima cena já pode estar subindo).
        onProgress: (next) => (abort.signal.aborted ? undefined : setProgress(next)),
        onStarted: (started) => {
          handle.current = started;
        },
        finish: () => ({ sceneFile: live.current.scene ?? read.defaultScene, name: live.current.name.trim() === '' ? null : live.current.name.trim() }),
        signal: abort.signal,
      });
      setNumber(job.number);
      setPhase('uploaded');
      window.history.replaceState(null, '', `/jobs/new?draft=${job.number}`);
    } catch (caught) {
      if (abort.signal.aborted) return;
      setPhase('failed');
      setError(messageOf(caught));
    }
  }, [sceneExtensions]);

  /** "Cancel upload" (e "Choose another file" no upload falho): para o envio e volta a soltar a cena. */
  const cancel = useCallback(() => {
    upload.current?.abort();
    upload.current = null;
    handle.current = null;
    live.current.scene = null;
    setPhase('empty');
    setFileName(null);
    setReading(null);
    setScene(null);
    setJpeg(null);
    setProgress({ loaded: 0, total: 0 });
    setError(null);
    if (!live.current.nameTouched) setForm((current) => ({ ...current, name: '' }));
  }, []);

  /** O artista trocou o `.c4d` do zip (só enquanto sobe: depois, o job já leu aquele). */
  const chooseScene = useCallback(
    async (next: string) => {
      if (reading === null || phase !== 'uploading') return;
      setScene(next);
      live.current.scene = next;
      const preview = await reading.preview(next);
      setJpeg(preview);
      if (!live.current.nameTouched) setForm((current) => ({ ...current, name: jobNameFromScene(next) }));
      if (preview !== null) void handle.current?.replaceThumb(preview);
    },
    [phase, reading],
  );

  // A quantidade de frames sempre à vista (14/10/2026): a faixa da cena do take escolhido, ou a digitada.
  const currentTake = draft?.takes.find((take) => take.current) ?? null;
  // Mais de um take na cena (22/10/2026): as caixinhas; sem mexer, vale o atual.
  const manyTakes = (draft?.takes.length ?? 0) > 1;
  const currentName = currentTake?.name ?? null;
  const marked = useMemo(() => (manyTakes ? (form.takes.length > 0 ? form.takes : currentName === null ? [] : [currentName]) : []), [currentName, form.takes, manyTakes]);
  const chosenTakes = manyTakes ? (draft?.takes ?? []).filter((take) => marked.includes(take.name)) : [];
  const chosenTake = draft?.takes.find((candidate) => candidate.name === form.take) ?? currentTake;
  const analyzed = draft?.probe === 'done';
  const frames = manyTakes && analyzed ? takesPlan(form, chosenTakes, null) : { ...framesPlan(form, analyzed ? (chosenTake?.frames ?? draft?.sceneFrames ?? null) : null), jobs: 1 };
  // O aviso do "Current Frame" é do take atual, o que a análise resumiu.
  const onlyCurrent = manyTakes ? marked.length === 1 && marked[0] === currentTake?.name : form.take === null || form.take === currentTake?.name;
  const currentFrame = form.framesMode === 'scene' && onlyCurrent ? (draft?.currentFrame ?? null) : null;

  const blockReason =
    sendBlockReason({ uploaded: phase === 'uploaded' && draft !== null, probe: draft?.probe ?? 'waiting', blocked: draft?.blocked ?? null, priorityCeiling, mustChooseBilling: draft?.billingChoice === 'choose' }, form) ??
    (manyTakes && marked.length === 0 ? 'Choose at least one take.' : null);

  const choosesBilling = draft?.billingChoice === 'choose';
  const choosesRenderer = draft !== null && draft.renderers.length > 1;
  const send = useCallback(async () => {
    if (number === null || blockReason !== null) return;
    setBusy(true);
    setError(null);
    try {
      const sent = await sendJobDraft(number, {
        name: form.name.trim(),
        frames: form.framesMode === 'custom' ? form.frames : null,
        take: manyTakes ? (marked[0] ?? null) : form.take,
        ...(manyTakes && marked.length > 1 ? { takes: [...marked] } : {}),
        priority: wholeNumber(form.priority) ?? 50,
        deadline: form.deadline === '' ? null : new Date(form.deadline).toISOString(),
        billing: choosesBilling ? (form.billing ?? null) : null,
        upscale: form.upscale,
        ...(choosesRenderer ? { recipe: form.renderer } : {}),
      });
      // Um job por take: a lista mostra todos.
      router.push(sent.jobs.length > 1 ? '/jobs' : `/jobs/${number}`);
    } catch (caught) {
      setError(messageOf(caught));
      setBusy(false);
    }
  }, [blockReason, choosesBilling, choosesRenderer, form, manyTakes, marked, number, router]);

  return {
    phase,
    fileName,
    scenes: reading?.scenes ?? (scene === null ? [] : [scene]),
    scene,
    chooseScene,
    thumbUrl: localThumb ?? draft?.thumbUrl ?? null,
    progress,
    number,
    draft,
    form,
    edit,
    pick,
    cancel,
    blockReason,
    frames,
    marked,
    currentFrame,
    send,
    busy,
    error,
  };
}

export type NewJobApi = ReturnType<typeof useNewJob>;
