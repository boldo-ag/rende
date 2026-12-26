-- Apagar job sem perder as horas (14/10/2026): o job apagado fica, escondido (`deletedAt`), com as tentativas.
-- AlterTable
ALTER TABLE "Job" ADD COLUMN     "deletedAt" TIMESTAMP(3);
