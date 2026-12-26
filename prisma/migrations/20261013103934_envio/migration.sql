-- CreateEnum
CREATE TYPE "SceneUploadStatus" AS ENUM ('UPLOADING', 'DONE', 'ABORTED');

-- AlterTable
ALTER TABLE "Job" ADD COLUMN     "thumbKey" TEXT;

-- CreateTable
CREATE TABLE "SceneUpload" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "key" TEXT NOT NULL,
    "uploadId" TEXT,
    "partBytes" INTEGER NOT NULL,
    "parts" INTEGER NOT NULL,
    "thumbBytes" INTEGER,
    "status" "SceneUploadStatus" NOT NULL DEFAULT 'UPLOADING',
    "jobId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "SceneUpload_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SceneUpload_key_key" ON "SceneUpload"("key");

-- CreateIndex
CREATE UNIQUE INDEX "SceneUpload_jobId_key" ON "SceneUpload"("jobId");

-- CreateIndex
CREATE INDEX "SceneUpload_ownerId_status_idx" ON "SceneUpload"("ownerId", "status");

-- AddForeignKey
ALTER TABLE "SceneUpload" ADD CONSTRAINT "SceneUpload_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SceneUpload" ADD CONSTRAINT "SceneUpload_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE SET NULL ON UPDATE CASCADE;
