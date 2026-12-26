'use client';

/**
 * O ESTADO DA TELA "NEW UPSCALE JOB" (marco 10): soltar o zip de imagens, ver quantas imagens há na
 * raiz dele, escolher 2× ou 4×, a prioridade e (para quem aluga máquina) para quem — e "Upscale N
 * images", que sobe o zip direto para o R2 e cria o job já mandado (`completeSceneUpload` com
 * `upscale`). Sem análise: as imagens são lidas do índice do zip, aqui no navegador.
 *
 *   empty → reading (o índice do zip) → ready (o formulário) → uploading → `/jobs/12`
 *
 * "Cancel upload" (21/10/2026) para o envio na hora e volta ao formulário (`ready`), com o mesmo zip:
 * dá para mandar de novo ou trocar em "Choose another zip".
 */

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';

import { messageOf } from '@/lib/client/api';
import { readImagesZip } from '@/lib/client/scene-file';
import { uploadScene, type UploadProgress } from '@/lib/client/upload';
import type { BillingChoice } from '@/lib/jobs/billing';
import { wholeNumber } from '@/lib/jobs/draft-rules';

export type UpscalePhase = 'empty' | 'reading' | 'ready' | 'uploading' | 'failed';

export interface UpscaleForm {
  readonly name: string;
  readonly scale: 2 | 4;
  readonly priority: string;
  readonly billing: 'COMPANY' | 'PERSONAL' | null;
}

export function useNewUpscale(priorityCeiling: number, billingChoice: BillingChoice) {
  const router = useRouter();
  const [phase, setPhase] = useState<UpscalePhase>('empty');
  const [file, setFile] = useState<File | null>(null);
  const [images, setImages] = useState<readonly string[]>([]);
  const [form, setForm] = useState<UpscaleForm>({ name: '', scale: 2, priority: '50', billing: null });
  const [progress, setProgress] = useState<UploadProgress>({ loaded: 0, total: 0 });
  const [error, setError] = useState<string | null>(null);
  const upload = useRef<AbortController | null>(null);

  // Fechar a aba no meio do upload pede confirmação ao navegador.
  useEffect(() => {
    if (phase !== 'uploading') return undefined;
    const warn = (event: BeforeUnloadEvent): void => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [phase]);

  const edit = useCallback((change: Partial<UpscaleForm>) => setForm((current) => ({ ...current, ...change })), []);

  const pick = useCallback(async (picked: File) => {
    setError(null);
    setPhase('reading');
    try {
      const found = await readImagesZip(picked);
      setFile(picked);
      setImages(found);
      setForm((current) => ({ ...current, name: current.name === '' ? picked.name.replace(/\.zip$/iu, '') : current.name }));
      setPhase('ready');
    } catch (caught) {
      setPhase('empty');
      setError(messageOf(caught));
    }
  }, []);

  const priority = wholeNumber(form.priority);
  const blockReason =
    file === null
      ? 'Drop a .zip of images first.'
      : form.name.trim() === ''
        ? 'Give the job a name.'
        : priority === null || priority < 0 || priority > priorityCeiling
          ? `Priority goes from 0 to ${priorityCeiling}.`
          : billingChoice === 'choose' && form.billing === null
            ? 'Choose who this job is for.'
            : null;

  const send = useCallback(async () => {
    if (file === null || blockReason !== null) return;
    setPhase('uploading');
    setError(null);
    const abort = new AbortController();
    upload.current = abort;
    try {
      const job = await uploadScene(file, {
        thumb: null,
        signal: abort.signal,
        onProgress: (next) => (abort.signal.aborted ? undefined : setProgress(next)),
        finish: () => ({
          sceneFile: file.name,
          name: form.name.trim(),
          upscale: { scale: form.scale, images, priority: priority ?? 50, billing: billingChoice === 'choose' ? form.billing : null },
        }),
      });
      router.push(`/jobs/${job.number}`);
    } catch (caught) {
      if (abort.signal.aborted) return;
      setPhase('failed');
      setError(messageOf(caught));
    }
  }, [billingChoice, blockReason, file, form, images, priority, router]);

  const cancel = useCallback(() => {
    upload.current?.abort();
    upload.current = null;
    setProgress({ loaded: 0, total: 0 });
    setPhase('ready');
  }, []);

  const reset = useCallback(() => {
    setFile(null);
    setImages([]);
    setPhase('empty');
    setError(null);
  }, []);

  return { phase, file, images, form, edit, pick, send, cancel, reset, progress, error, blockReason, priorityCeiling, billingChoice };
}

export type NewUpscaleApi = ReturnType<typeof useNewUpscale>;
