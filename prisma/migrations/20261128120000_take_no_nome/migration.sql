-- O take no nome dos arquivos, gravado no job: o "Render again" copia (antes, o `claim` olhava o `takeGroup`).
ALTER TABLE "Job" ADD COLUMN "takeInName" BOOLEAN NOT NULL DEFAULT false;
UPDATE "Job" SET "takeInName" = true WHERE "takeGroup" IS NOT NULL AND "take" IS NOT NULL;
-- Por que a tentativa voltou para a fila: o limite de "node error" seguidos conta por ela.
ALTER TABLE "TaskAttempt" ADD COLUMN "lostCause" TEXT;
