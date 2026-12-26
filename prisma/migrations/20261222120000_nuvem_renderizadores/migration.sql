-- A nuvem com a escolha dos renderizadores (22/12/2026, etapa 6 de notas internas): o que cada VM
-- instala, e se ela pega licença da Maxon. As VMs de antes: o Cinema 4D com o Redshift, com licença.

-- AlterTable
ALTER TABLE "CloudVm" ADD COLUMN     "maxonLicense" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "recipes" TEXT[] DEFAULT ARRAY['c4d-redshift']::TEXT[];

