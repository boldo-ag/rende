-- Marco 10 (15/10/2026): o upscale — o job avulso (JobKind), o fator e o modelo, e a tarefa UPSCALE.
-- CreateEnum
CREATE TYPE "JobKind" AS ENUM ('RENDER', 'UPSCALE');

-- AlterEnum
ALTER TYPE "TaskKind" ADD VALUE 'UPSCALE';

-- AlterTable
ALTER TABLE "Job" ADD COLUMN     "kind" "JobKind" NOT NULL DEFAULT 'RENDER',
ADD COLUMN     "upscale" INTEGER,
ADD COLUMN     "upscaleInputs" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "upscaleModel" TEXT;
