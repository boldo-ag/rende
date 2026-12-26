-- Apagar máquina (14/10/2026): a que tem histórico de render só some da tela (`removedAt`).
-- AlterTable
ALTER TABLE "Machine" ADD COLUMN     "removedAt" TIMESTAMP(3);
