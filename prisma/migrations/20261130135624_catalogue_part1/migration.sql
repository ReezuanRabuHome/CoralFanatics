-- CreateEnum
CREATE TYPE "PendingUploadStatus" AS ENUM ('WAITING', 'READY', 'ATTACHED');

-- AlterEnum
ALTER TYPE "MovementType" ADD VALUE 'REVERSAL';

-- AlterTable
ALTER TABLE "Category" ADD COLUMN     "specimenCode" TEXT;

-- AlterTable
ALTER TABLE "InventoryMovement" ADD COLUMN     "amountCents" INTEGER;

-- AlterTable
ALTER TABLE "Specimen" DROP COLUMN "tankLocation",
ADD COLUMN     "firstPublishedAt" TIMESTAMP(3),
ADD COLUMN     "soldPriceCents" INTEGER;

-- CreateTable
CREATE TABLE "PendingUpload" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "maxBytes" INTEGER NOT NULL,
    "status" "PendingUploadStatus" NOT NULL DEFAULT 'WAITING',
    "keyBase" TEXT,
    "width" INTEGER,
    "height" INTEGER,
    "dominantColour" TEXT,
    "blurDataUrl" TEXT,
    "warning" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PendingUpload_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PendingUpload_tokenHash_key" ON "PendingUpload"("tokenHash");

-- CreateIndex
CREATE INDEX "PendingUpload_userId_status_idx" ON "PendingUpload"("userId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "Category_specimenCode_key" ON "Category"("specimenCode");


-- Hand-written (Phase 3 Part 1)
-- Coral ID codes are three capital letters.
ALTER TABLE "Category" ADD CONSTRAINT "Category_specimen_code_format" CHECK ("specimenCode" IS NULL OR "specimenCode" ~ '^[A-Z]{3}$');
-- An in-store sale price is never negative.
ALTER TABLE "Specimen" ADD CONSTRAINT "Specimen_sold_price" CHECK ("soldPriceCents" IS NULL OR "soldPriceCents" >= 0);
-- Mushrooms are now a sub-category of Soft corals (SFT): their counter moves with them.
UPDATE "SpecimenSequence" SET "prefix" = 'SFT' WHERE "prefix" = 'MUS' AND NOT EXISTS (SELECT 1 FROM "SpecimenSequence" WHERE "prefix" = 'SFT');
