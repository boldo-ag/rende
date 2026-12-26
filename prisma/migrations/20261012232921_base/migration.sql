-- CreateEnum
CREATE TYPE "Role" AS ENUM ('ADMIN', 'ARTIST');

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT,
    "role" "Role" NOT NULL DEFAULT 'ARTIST',
    "disabledAt" TIMESTAMP(3),
    "contaSub" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SessaoConta" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "contaSub" TEXT NOT NULL,
    "contaSid" TEXT,
    "tipo" TEXT NOT NULL DEFAULT 'web',
    "idToken" TEXT,
    "papeis" TEXT[],
    "statusConferidoEm" TIMESTAMP(3) NOT NULL,
    "expiraEm" TIMESTAMP(3) NOT NULL,
    "ultimoUso" TIMESTAMP(3) NOT NULL,
    "ip" TEXT,
    "userAgent" TEXT,
    "criadaEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SessaoConta_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "User_contaSub_key" ON "User"("contaSub");

-- CreateIndex
CREATE INDEX "SessaoConta_contaSub_idx" ON "SessaoConta"("contaSub");

-- CreateIndex
CREATE INDEX "SessaoConta_contaSid_idx" ON "SessaoConta"("contaSid");

-- CreateIndex
CREATE INDEX "SessaoConta_userId_idx" ON "SessaoConta"("userId");

-- AddForeignKey
ALTER TABLE "SessaoConta" ADD CONSTRAINT "SessaoConta_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
