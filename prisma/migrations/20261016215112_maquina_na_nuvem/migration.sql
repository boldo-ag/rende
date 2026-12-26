-- CreateEnum
CREATE TYPE "CloudVmStatus" AS ENUM ('CREATING', 'INSTALLING', 'LICENSING', 'STARTING', 'READY', 'STOPPING', 'DELETING', 'OFF');

-- CreateTable
CREATE TABLE "CloudVm" (
    "id" TEXT NOT NULL,
    "machineId" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'massed',
    "instanceId" TEXT,
    "product" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "gpuCount" INTEGER NOT NULL,
    "centsPerHour" INTEGER NOT NULL,
    "region" TEXT,
    "ip" TEXT,
    "status" "CloudVmStatus" NOT NULL DEFAULT 'CREATING',
    "idleShutdown" BOOLEAN NOT NULL DEFAULT true,
    "setupCodeHash" TEXT,
    "setupCodeUsedAt" TIMESTAMP(3),
    "installingAt" TIMESTAMP(3),
    "licensingAt" TIMESTAMP(3),
    "startingAt" TIMESTAMP(3),
    "readyAt" TIMESTAMP(3),
    "stepAt" TIMESTAMP(3) NOT NULL,
    "stopRequestedAt" TIMESTAMP(3),
    "stopReason" TEXT,
    "licenseReleasedAt" TIMESTAMP(3),
    "terminatedAt" TIMESTAMP(3),
    "failure" TEXT,
    "alertedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CloudVm_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CloudVm_setupCodeHash_key" ON "CloudVm"("setupCodeHash");

-- CreateIndex
CREATE INDEX "CloudVm_machineId_createdAt_idx" ON "CloudVm"("machineId", "createdAt");

-- CreateIndex
CREATE INDEX "CloudVm_status_idx" ON "CloudVm"("status");

-- AddForeignKey
ALTER TABLE "CloudVm" ADD CONSTRAINT "CloudVm_machineId_fkey" FOREIGN KEY ("machineId") REFERENCES "Machine"("id") ON DELETE CASCADE ON UPDATE CASCADE;
