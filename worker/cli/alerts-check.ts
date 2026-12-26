/**
 * A CONFERÊNCIA DOS ALERTAS AGORA (marco 12) — a mesma que o worker roda a cada 5 min, uma vez, na hora:
 * para conferir o Planner depois de pôr o token, ou para ver o que viraria alerta.
 *
 *   cd /opt/rende && sudo docker compose exec -T worker npx tsx worker/cli/alerts-check.ts
 *
 * Lê o Planner na hora (sem esperar os 15 min). O resultado vai no stdout, em JSON.
 */

// PRIMEIRO import, de propósito: o `.env` tem que estar carregado antes de `db/client` ser avaliado.
import 'dotenv/config';

import { runAlertCheck } from '@/lib/alerts/check';
import { plannerFromEnv } from '@/lib/planner/client';
import { cloudsFromEnv } from '@/lib/cloud/env';
import { db } from '@/lib/db/client';

async function main(): Promise<number> {
  const planner = plannerFromEnv();
  // Sem esperar os 15 min: a cópia do Planner "venceu".
  if (planner !== null) await db.alertCheck.updateMany({ where: { id: 'last' }, data: { plannerAt: null } });
  const round = await runAlertCheck({ db, now: new Date(), user: { kind: 'system', reason: 'cli.alerts-check' } }, { planner, clouds: cloudsFromEnv() });
  const open = await db.alert.findMany({ where: { status: 'OPEN' }, orderBy: { notifiedAt: 'desc' }, select: { level: true, title: true } });
  const projects = await db.plannerProject.count({ where: { active: true } });
  process.stdout.write(`${JSON.stringify({ ...round, plannerProjects: projects, open }, null, 2)}\n`);
  return 0;
}

main()
  .then((code) => db.$disconnect().finally(() => process.exit(code)))
  .catch((error: unknown) => {
    process.stderr.write(`alerts-check: ${error instanceof Error ? error.message : String(error)}\n`);
    void db.$disconnect().finally(() => process.exit(1));
  });
