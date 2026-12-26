-- A versão do Redshift (13/11/2026): a da máquina e a que o job prendeu no primeiro frame.
ALTER TABLE "Machine" ADD COLUMN "redshiftVersion" TEXT;
ALTER TABLE "Job" ADD COLUMN "redshiftVersion" TEXT;
