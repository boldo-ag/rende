-- Marco 8 (15/10/2026): o tempo de cada frame (RenderedFrame) e o "Update agent" pelo painel (Machine.updateRequestedAt).
-- AlterTable
ALTER TABLE "Machine" ADD COLUMN     "updateRequestedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "RenderedFrame" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "machineId" TEXT,
    "lane" INTEGER NOT NULL DEFAULT 0,
    "frame" INTEGER NOT NULL,
    "seconds" DOUBLE PRECISION,
    "redshiftSeconds" DOUBLE PRECISION,
    "finishedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RenderedFrame_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RenderedFrame_taskId_idx" ON "RenderedFrame"("taskId");

-- CreateIndex
CREATE UNIQUE INDEX "RenderedFrame_jobId_frame_key" ON "RenderedFrame"("jobId", "frame");

-- AddForeignKey
ALTER TABLE "RenderedFrame" ADD CONSTRAINT "RenderedFrame_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RenderedFrame" ADD CONSTRAINT "RenderedFrame_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RenderedFrame" ADD CONSTRAINT "RenderedFrame_machineId_fkey" FOREIGN KEY ("machineId") REFERENCES "Machine"("id") ON DELETE SET NULL ON UPDATE CASCADE;
