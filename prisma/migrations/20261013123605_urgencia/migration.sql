-- CreateEnum
CREATE TYPE "TaskSlot" AS ENUM ('RENDER', 'PROBE');

-- AlterEnum
ALTER TYPE "AttemptOutcome" ADD VALUE 'YIELDED';

-- AlterTable
ALTER TABLE "Task" ADD COLUMN     "yieldForJobId" TEXT,
ADD COLUMN     "yieldRequestedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "TaskAttempt" ADD COLUMN     "slot" "TaskSlot" NOT NULL DEFAULT 'RENDER';

-- CreateIndex
CREATE INDEX "Task_yieldForJobId_idx" ON "Task"("yieldForJobId");

-- AddForeignKey
ALTER TABLE "Task" ADD CONSTRAINT "Task_yieldForJobId_fkey" FOREIGN KEY ("yieldForJobId") REFERENCES "Job"("id") ON DELETE SET NULL ON UPDATE CASCADE;
