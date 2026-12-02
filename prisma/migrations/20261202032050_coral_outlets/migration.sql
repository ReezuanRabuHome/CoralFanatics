-- Outlets design, decision 2: every coral and unique piece sits at exactly one outlet. Hand-edited for the backfill:
-- the column is added empty, every existing piece is put at Changi Road (Hexacube) (staff then move what is at
-- Yishun), and only then is it required.

-- AlterEnum
ALTER TYPE "MovementType" ADD VALUE 'TRANSFER';

-- AlterTable
ALTER TABLE "InventoryMovement" ADD COLUMN     "fromOutletId" TEXT,
ADD COLUMN     "toOutletId" TEXT;

-- AlterTable (backfill, then required)
ALTER TABLE "Specimen" ADD COLUMN     "outletId" TEXT;
UPDATE "Specimen" SET "outletId" = 'outlet_changi_road' WHERE "outletId" IS NULL;
ALTER TABLE "Specimen" ALTER COLUMN "outletId" SET NOT NULL;

-- CreateIndex
CREATE INDEX "Specimen_outletId_status_idx" ON "Specimen"("outletId", "status");

-- AddForeignKey
ALTER TABLE "Specimen" ADD CONSTRAINT "Specimen_outletId_fkey" FOREIGN KEY ("outletId") REFERENCES "Outlet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryMovement" ADD CONSTRAINT "InventoryMovement_fromOutletId_fkey" FOREIGN KEY ("fromOutletId") REFERENCES "Outlet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryMovement" ADD CONSTRAINT "InventoryMovement_toOutletId_fkey" FOREIGN KEY ("toOutletId") REFERENCES "Outlet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written: a move names two different outlets; nothing else names either.
ALTER TABLE "InventoryMovement" ADD CONSTRAINT "InventoryMovement_transfer_outlets" CHECK (
  ("fromOutletId" IS NULL AND "toOutletId" IS NULL) OR ("fromOutletId" IS NOT NULL AND "toOutletId" IS NOT NULL AND "fromOutletId" <> "toOutletId")
);
