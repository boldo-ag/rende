-- CreateEnum
CREATE TYPE "AlertLevel" AS ENUM ('URGENT', 'WARNING', 'FARM', 'INFO');

-- CreateEnum
CREATE TYPE "AlertStatus" AS ENUM ('OPEN', 'RESOLVED', 'DISMISSED');

-- AlterTable
ALTER TABLE "Job" ADD COLUMN     "plannerProject" TEXT;

-- CreateTable
CREATE TABLE "Alert" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "level" "AlertLevel" NOT NULL,
    "status" "AlertStatus" NOT NULL DEFAULT 'OPEN',
    "title" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "history" JSONB NOT NULL DEFAULT '[]',
    "jobId" TEXT,
    "notifiedAt" TIMESTAMP(3) NOT NULL,
    "snoozedUntil" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "dismissedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Alert_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AlertSeen" (
    "alertId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "seenAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AlertSeen_pkey" PRIMARY KEY ("alertId","userId")
);

-- CreateTable
CREATE TABLE "PlannerProject" (
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "jobCode" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "phaseLabel" TEXT,
    "phaseEnd" DATE,
    "deliveryLabel" TEXT,
    "deliveryDate" DATE,
    "renderDeadline" TIMESTAMP(3),
    "deadlineLabel" TEXT,
    "fetchedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlannerProject_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "AlertCheck" (
    "id" TEXT NOT NULL,
    "checkedAt" TIMESTAMP(3) NOT NULL,
    "plannerAt" TIMESTAMP(3),
    "quiet" JSONB NOT NULL DEFAULT '[]',

    CONSTRAINT "AlertCheck_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Alert_status_level_idx" ON "Alert"("status", "level");

-- CreateIndex
CREATE INDEX "Alert_key_status_idx" ON "Alert"("key", "status");

-- CreateIndex
CREATE INDEX "Alert_notifiedAt_idx" ON "Alert"("notifiedAt");

-- CreateIndex
CREATE INDEX "AlertSeen_userId_idx" ON "AlertSeen"("userId");

-- AddForeignKey
ALTER TABLE "Alert" ADD CONSTRAINT "Alert_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AlertSeen" ADD CONSTRAINT "AlertSeen_alertId_fkey" FOREIGN KEY ("alertId") REFERENCES "Alert"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AlertSeen" ADD CONSTRAINT "AlertSeen_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
