-- 16/10/2026: 1 frame por tarefa (era 10). O campo saiu da tela; os jobs que já existem não mudam.
-- AlterTable
ALTER TABLE "Job" ALTER COLUMN "chunkSize" SET DEFAULT 1;
