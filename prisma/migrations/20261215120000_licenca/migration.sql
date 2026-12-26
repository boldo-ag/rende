-- A máquina sem licença da Maxon (15/12/2026): o email de alerta, uma vez por situação.
ALTER TABLE "Machine" ADD COLUMN "licenseAlertedAt" TIMESTAMP(3);
