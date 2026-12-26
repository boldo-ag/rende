-- 0.8.1 (a queda com 4 pistas): o `claim` conta as tentativas que rodam de uma máquina a cada pedido.
-- DropIndex
DROP INDEX "TaskAttempt_machineId_idx";

-- CreateIndex
CREATE INDEX "TaskAttempt_machineId_outcome_idx" ON "TaskAttempt"("machineId", "outcome");
