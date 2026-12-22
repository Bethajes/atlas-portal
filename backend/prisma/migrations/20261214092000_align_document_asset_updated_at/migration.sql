-- Align the DocumentAsset table with Prisma's @updatedAt convention. Prisma
-- maintains updatedAt client-side, so the column must not have a DB default.
ALTER TABLE "DocumentAsset" ALTER COLUMN "updatedAt" DROP DEFAULT;
