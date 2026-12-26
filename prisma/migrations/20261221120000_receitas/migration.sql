-- Os renderizadores por receita, etapa 3b (21/12/2026, notas internas).
-- O job guarda a receita (recipeId, recipeVersion), e a máquina, as que ela roda (MachineRecipe). O texto das
-- receitas (RecipeVersion) entra quando o worker sobe, de recipes/*.yaml.

-- CreateEnum
CREATE TYPE "RecipeAccess" AS ENUM ('OFF', 'ADMINS', 'EVERYONE');

-- CreateTable
CREATE TABLE "Recipe" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "adapter" TEXT NOT NULL,
    "access" "RecipeAccess" NOT NULL DEFAULT 'OFF',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Recipe_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecipeVersion" (
    "recipeId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "yaml" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RecipeVersion_pkey" PRIMARY KEY ("recipeId","version")
);

-- CreateTable
CREATE TABLE "MachineRecipe" (
    "machineId" TEXT NOT NULL,
    "recipeId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "seenAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MachineRecipe_pkey" PRIMARY KEY ("machineId","recipeId")
);

-- A receita de hoje (o texto vem do worker): o Redshift, para todos.
INSERT INTO "Recipe" ("id", "name", "adapter", "access", "updatedAt") VALUES
    ('c4d-redshift', 'Cinema 4D + Redshift', 'c4d', 'EVERYONE', CURRENT_TIMESTAMP);

-- O job: a receita dele.
ALTER TABLE "Job" ADD COLUMN "recipeId" TEXT NOT NULL DEFAULT 'c4d-redshift',
ADD COLUMN "recipeVersion" INTEGER NOT NULL DEFAULT 1;

-- A máquina: todas rodam o Redshift (ligado, como hoje).
INSERT INTO "MachineRecipe" ("machineId", "recipeId", "enabled", "seenAt", "updatedAt")
    SELECT "id", 'c4d-redshift', true, COALESCE("lastSeenAt", CURRENT_TIMESTAMP), CURRENT_TIMESTAMP FROM "Machine";

-- AddForeignKey
ALTER TABLE "Job" ADD CONSTRAINT "Job_recipeId_fkey" FOREIGN KEY ("recipeId") REFERENCES "Recipe"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecipeVersion" ADD CONSTRAINT "RecipeVersion_recipeId_fkey" FOREIGN KEY ("recipeId") REFERENCES "Recipe"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecipeVersion" ADD CONSTRAINT "RecipeVersion_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachineRecipe" ADD CONSTRAINT "MachineRecipe_machineId_fkey" FOREIGN KEY ("machineId") REFERENCES "Machine"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachineRecipe" ADD CONSTRAINT "MachineRecipe_recipeId_fkey" FOREIGN KEY ("recipeId") REFERENCES "Recipe"("id") ON DELETE CASCADE ON UPDATE CASCADE;
