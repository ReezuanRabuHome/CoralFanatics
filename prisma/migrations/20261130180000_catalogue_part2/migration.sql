-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "firstPublishedAt" TIMESTAMP(3);


-- Hand-written (Phase 3 Part 2)
-- Counted-stock history is append-only: never edited, and never deleted.
-- The one exception is a never-published coral draft's own rows (specimen set, no inventory item),
-- which discardDraft removes together with the draft.
CREATE FUNCTION inventory_movement_append_only() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' OR OLD."inventoryItemId" IS NOT NULL THEN
    RAISE EXCEPTION 'inventory history is append-only';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "InventoryMovement_append_only"
BEFORE UPDATE OR DELETE ON "InventoryMovement"
FOR EACH ROW EXECUTE FUNCTION inventory_movement_append_only();

ALTER TABLE "ProductVariant" ADD CONSTRAINT "ProductVariant_compare_at" CHECK ("compareAtPriceCents" IS NULL OR "compareAtPriceCents" >= 0);
ALTER TABLE "InventoryItem" ADD CONSTRAINT "InventoryItem_threshold" CHECK ("lowStockThreshold" >= 0);
