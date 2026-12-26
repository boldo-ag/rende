-- Marco 9 (15/10/2026): a manutenção pelo painel — o estado da máquina, reiniciar, limpar o cache, o log do agente e os alertas.
-- AlterTable
ALTER TABLE "Machine" ADD COLUMN     "cleanRequestedAt" TIMESTAMP(3),
ADD COLUMN     "cleanedAt" TIMESTAMP(3),
ADD COLUMN     "cleanedBytes" BIGINT,
ADD COLUMN     "diskAlertedAt" TIMESTAMP(3),
ADD COLUMN     "failAlertedAt" TIMESTAMP(3),
ADD COLUMN     "hotAlertedAt" TIMESTAMP(3),
ADD COLUMN     "logAt" TIMESTAMP(3),
ADD COLUMN     "logRequestedAt" TIMESTAMP(3),
ADD COLUMN     "logTail" TEXT,
ADD COLUMN     "restartRequestedAt" TIMESTAMP(3),
ADD COLUMN     "telemetry" JSONB,
ADD COLUMN     "telemetryAt" TIMESTAMP(3);
