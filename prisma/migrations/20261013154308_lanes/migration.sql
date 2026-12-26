-- AlterTable
ALTER TABLE "Machine" ADD COLUMN     "renderLanes" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "TaskAttempt" ADD COLUMN     "lane" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "timings" JSONB;
