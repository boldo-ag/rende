-- Marco 6 (fechar a Fase 1): o último email de "máquina caiu" e a lista do que apagar no R2 (o job apagado).
-- AlterTable
ALTER TABLE "Machine" ADD COLUMN     "downAlertedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "StorageTrash" (
    "key" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StorageTrash_pkey" PRIMARY KEY ("key")
);
