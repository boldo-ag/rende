-- Marco 7 (locadores e o relatório): o dono da máquina, o valor da placa e o "Acme available"; o job da empresa ou pessoal; as placas de cada tentativa; o registro dos switches; o papel LESSOR.
-- CreateEnum
CREATE TYPE "JobBilling" AS ENUM ('COMPANY', 'PERSONAL');

-- AlterEnum
ALTER TYPE "Role" ADD VALUE 'LESSOR';

-- AlterTable
ALTER TABLE "Job" ADD COLUMN     "billing" "JobBilling" NOT NULL DEFAULT 'COMPANY';

-- AlterTable
ALTER TABLE "Machine" ADD COLUMN     "companyAvailable" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "gpuHourRate" DECIMAL(10,4),
ADD COLUMN     "ownerId" TEXT;

-- AlterTable
ALTER TABLE "TaskAttempt" ADD COLUMN     "gpus" INTEGER;

-- CreateTable
CREATE TABLE "MachineSwitch" (
    "id" TEXT NOT NULL,
    "machineId" TEXT NOT NULL,
    "switch" TEXT NOT NULL,
    "value" BOOLEAN NOT NULL,
    "actorUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MachineSwitch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MachineSwitch_machineId_createdAt_idx" ON "MachineSwitch"("machineId", "createdAt");

-- AddForeignKey
ALTER TABLE "Machine" ADD CONSTRAINT "Machine_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachineSwitch" ADD CONSTRAINT "MachineSwitch_machineId_fkey" FOREIGN KEY ("machineId") REFERENCES "Machine"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachineSwitch" ADD CONSTRAINT "MachineSwitch_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
