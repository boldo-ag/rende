/**
 * O SILÊNCIO GERAL (`src/lib/jobs/silence.ts`, 0.8.1, a queda de 13/10/2026): quando nenhuma máquina
 * chega ao servidor, o worker segura o vencimento dos aluguéis — e a máquina que sumiu enquanto as
 * outras eram ouvidas continua perdendo a tarefa, como sempre. E o `/ready` que não fica pendurado
 * num banco que não responde.
 */
import { describe, expect, it } from 'vitest';

import { DEFAULT_TIMING } from '@/lib/agent/timing';
import type { Db } from '@/lib/db/types';
import { probeDatabase } from '@/lib/health';
import { holdsLease, isSilent, silenceAtStart, silentAfterSeconds, watchSilence, type SilenceWatch } from '@/lib/jobs/silence';

const T0 = new Date('2026-10-13T17:40:00.000Z');
const at = (seconds: number): Date => new Date(T0.getTime() + seconds * 1000);
const timing = DEFAULT_TIMING; // sinal de vida 15 s, aluguel 180 s

describe('the global silence', () => {
  it('is 3 heartbeats without any machine heard (45 s), or no machine ever heard', () => {
    expect(silentAfterSeconds(timing)).toBe(45);
    expect(isSilent(at(100), at(60), timing)).toBe(false);
    expect(isSilent(at(105), at(60), timing)).toBe(true);
    expect(isSilent(at(0), null, timing)).toBe(true);
  });

  it('the worker that just started holds every expired lease for one lease (it did not see what came before)', () => {
    const watch = silenceAtStart(at(0));
    expect(holdsLease(watch, at(10), at(-500), timing)).toBe(true);
    expect(holdsLease(watch, at(179), at(-500), timing)).toBe(true);
    expect(holdsLease(watch, at(181), at(-500), timing)).toBe(false);
  });

  it('a machine that vanished while the others were heard loses its task when the lease runs out, as before', () => {
    let watch: SilenceWatch = silenceAtStart(at(-1000));
    // As outras máquinas são ouvidas a cada 15 s: nenhum silêncio.
    for (let t = 0; t <= 300; t += 15) watch = watchSilence(watch, at(t), at(t - 3), timing);
    expect(watch.until).toEqual(at(-1000));
    // A tarefa da máquina que sumiu venceu em 200 s.
    expect(holdsLease(watch, at(210), at(200), timing)).toBe(false);
  });

  it('the incident: nobody heard for 3.5 min — no lease runs out; when they are heard again, each task gets a whole lease', () => {
    let watch: SilenceWatch = silenceAtStart(at(-1000));
    // Às 17:45 (at 300) o servidor para de ouvir as máquinas; o último contato foi às 300.
    for (let t = 300; t <= 510; t += 15) watch = watchSilence(watch, at(t), at(300), timing);
    expect(watch).toEqual({ from: at(300), until: null });
    // A tarefa renovada às 295 venceria às 475: espera.
    expect(holdsLease(watch, at(480), at(475), timing)).toBe(true);
    expect(holdsLease(watch, at(510), at(475), timing)).toBe(true);
    // A tarefa de uma máquina que já tinha sumido ANTES do silêncio (o aluguel venceu às 250): vence.
    expect(holdsLease(watch, at(480), at(250), timing)).toBe(false);
    // Às 17:48:30 (at 510 + 15) as máquinas voltam a ser ouvidas.
    watch = watchSilence(watch, at(525), at(522), timing);
    expect(watch).toEqual({ from: at(300), until: at(525) });
    // Um aluguel inteiro, contado da volta, para o sinal de vida de cada uma chegar.
    expect(holdsLease(watch, at(600), at(475), timing)).toBe(true);
    expect(holdsLease(watch, at(704), at(475), timing)).toBe(true);
    // Calada mesmo depois disso: era a máquina, e não o servidor.
    expect(holdsLease(watch, at(706), at(475), timing)).toBe(false);
    // E um silêncio novo começa do zero.
    watch = watchSilence(watch, at(900), at(800), timing);
    expect(watch).toEqual({ from: at(800), until: null });
  });
});

describe('/api/health/ready with a database that does not answer', () => {
  it('says busy within the timeout instead of hanging (the pool full, a lock held)', async () => {
    const stuck = { $queryRaw: () => new Promise(() => undefined) } as unknown as Db;
    const started = Date.now();
    expect(await probeDatabase(stuck, 50)).toEqual({ ok: false, reason: 'busy' });
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
