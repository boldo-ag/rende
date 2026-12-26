-- 16/10/2026: o app desktop do Rende. O código de uso único do login pela Conta (o mesmo modelo de outro app nosso).
-- CreateTable
CREATE TABLE "CodigoDesktop" (
    "id" TEXT NOT NULL,
    "sessaoId" TEXT NOT NULL,
    "desafio" TEXT NOT NULL,
    "cliente" TEXT NOT NULL,
    "expiraEm" TIMESTAMP(3) NOT NULL,
    "usadoEm" TIMESTAMP(3),
    "sessaoAberta" TEXT,

    CONSTRAINT "CodigoDesktop_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CodigoDesktop_expiraEm_idx" ON "CodigoDesktop"("expiraEm");
