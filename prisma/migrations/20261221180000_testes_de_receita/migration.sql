-- Os testes de receita (21/12/2026, etapa 4 de notas internas): uma tabela à parte da fila dos jobs.

-- CreateEnum
CREATE TYPE "RecipeTestStatus" AS ENUM ('QUEUED', 'RUNNING', 'PASSED', 'FAILED', 'EXPIRED');

-- CreateTable
CREATE TABLE "RecipeTest" (
    "id" TEXT NOT NULL,
    "recipeId" TEXT NOT NULL,
    "recipeVersion" INTEGER NOT NULL,
    "yaml" TEXT NOT NULL,
    "yamlHash" TEXT NOT NULL,
    "machineId" TEXT NOT NULL,
    "jobId" TEXT,
    "frame" INTEGER,
    "take" TEXT,
    "timeoutMinutes" INTEGER NOT NULL DEFAULT 30,
    "status" "RecipeTestStatus" NOT NULL DEFAULT 'QUEUED',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claimedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "result" JSONB,
    "previewKey" TEXT,

    CONSTRAINT "RecipeTest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RecipeTest_machineId_status_idx" ON "RecipeTest"("machineId", "status");

-- CreateIndex
CREATE INDEX "RecipeTest_yamlHash_idx" ON "RecipeTest"("yamlHash");

-- AddForeignKey
ALTER TABLE "RecipeTest" ADD CONSTRAINT "RecipeTest_machineId_fkey" FOREIGN KEY ("machineId") REFERENCES "Machine"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecipeTest" ADD CONSTRAINT "RecipeTest_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecipeTest" ADD CONSTRAINT "RecipeTest_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

