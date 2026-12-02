-- Outlets design, decision 3: counted stock is kept per outlet, one InventoryItem row per (size, outlet).
-- Hand-written (Prisma asks to confirm dropping the one-row-per-size unique index, which a non-interactive run can't):
-- every existing stock row is put at Changi Road (Hexacube), where the shop's stock was until now; staff then move
-- what is at Yishun ("Move stock"). Reservations and movements keep pointing at the same rows.

ALTER TABLE "InventoryItem" ADD COLUMN "outletId" TEXT;
UPDATE "InventoryItem" SET "outletId" = 'outlet_changi_road' WHERE "outletId" IS NULL;
ALTER TABLE "InventoryItem" ALTER COLUMN "outletId" SET NOT NULL;

-- DropIndex: a size now has one row per outlet
DROP INDEX "InventoryItem_variantId_key";

-- CreateIndex
CREATE UNIQUE INDEX "InventoryItem_variantId_outletId_key" ON "InventoryItem"("variantId", "outletId");
CREATE INDEX "InventoryItem_outletId_idx" ON "InventoryItem"("outletId");

-- AddForeignKey
ALTER TABLE "InventoryItem" ADD CONSTRAINT "InventoryItem_outletId_fkey" FOREIGN KEY ("outletId") REFERENCES "Outlet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
