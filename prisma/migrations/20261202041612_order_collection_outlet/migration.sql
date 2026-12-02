-- Outlets design, decision 5: a collection order names the outlet it is collected from. Hand-edited: collection
-- orders placed before outlets (when Q17 was open) are put at Changi Road (Hexacube), as the design moves all existing
-- data to the first outlet; delivery orders have none.

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "collectionOutletId" TEXT;
UPDATE "Order" SET "collectionOutletId" = 'outlet_changi_road' WHERE "fulfilmentMethod" = 'COLLECTION';

-- CreateIndex
CREATE INDEX "Order_collectionOutletId_scheduledDate_idx" ON "Order"("collectionOutletId", "scheduledDate");

-- AddForeignKey (an outlet with orders is never deleted, only closed)
ALTER TABLE "Order" ADD CONSTRAINT "Order_collectionOutletId_fkey" FOREIGN KEY ("collectionOutletId") REFERENCES "Outlet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
