/**
 * A MÁQUINA SEM LICENÇA (15/12/2026). O C4D sem a licença da Maxon falha em 2 s, e o agente pegava a
 * tarefa seguinte na hora: uma torre sem licença comia a fila inteira em minutos (a TOWER-02 no #670,
 * a TOWER-01 do #695 ao #704). Agora a tarefa que esbarra na licença volta para a fila sem contar
 * falha (`release` com `no-license`), e o agente tenta pegar uma licença LIVRE da conta (`mx1 license
 * assign`, só no Linux). Pegou: volta a pedir tarefa na hora. Não pegou: para de pedir por
 * `LICENSE_PAUSE_MS` e tenta de novo na próxima tarefa. A licença que voltou por fora (o "Transfer" no
 * portal da Maxon) também vale sem reiniciar nada. O servidor avisa os admins por email (`health-alerts.ts`).
 */

/** Quanto tempo a máquina sem licença fica sem pedir tarefa. */
export const LICENSE_PAUSE_MS = 10 * 60_000;

export class LicenseGate {
  private pausedUntil = 0;
  private trying: Promise<boolean> | null = null;

  /** `assign`: tenta pegar uma licença livre; `true`, a máquina tem licença agora. */
  constructor(
    private readonly assign: () => Promise<boolean> = async () => false,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * A licença faltou: tenta pegar uma (uma tentativa por vez, mesmo com várias pistas). `true`: pegou, e
   * o agente segue; `false`: nada de tarefa por `LICENSE_PAUSE_MS`.
   */
  async recover(): Promise<boolean> {
    this.trying ??= this.assign()
      .catch(() => false)
      .finally(() => {
        this.trying = null;
      });
    const ok = await this.trying;
    this.pausedUntil = ok ? 0 : this.now() + LICENSE_PAUSE_MS;
    return ok;
  }

  /** Quanto falta para pedir tarefa de novo (ms); 0: pode pedir. */
  waitMs(): number {
    return Math.max(0, this.pausedUntil - this.now());
  }
}
