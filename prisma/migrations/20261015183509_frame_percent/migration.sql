-- 15/10/2026: o percentual do frame que roda (as linhas "Progress: N%" do C4D, pelo sinal de vida), para a barra da tabela de tasks.
-- AlterTable
ALTER TABLE "Task" ADD COLUMN     "framePercent" INTEGER,
ADD COLUMN     "framePercentAt" TIMESTAMP(3);
