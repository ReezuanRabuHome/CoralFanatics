-- Integrity rules Prisma cannot express (Deliverable 8 §4), plus the starting sequence rows.
-- Unique "soldOrderItemId" (a specimen sold at most once) is a Prisma @unique in schema.prisma:
-- Postgres allows many NULLs in a unique index, which is exactly the partial index in §4.

-- exactly one target on polymorphic rows
ALTER TABLE "CartItem"  ADD CONSTRAINT "CartItem_one_target"  CHECK ((("variantId" IS NULL) <> ("specimenId" IS NULL)));
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_one_target" CHECK ((("variantId" IS NULL) <> ("specimenId" IS NULL)));
ALTER TABLE "ProductImage" ADD CONSTRAINT "ProductImage_one_owner" CHECK ((("productId" IS NULL) <> ("specimenId" IS NULL)));
ALTER TABLE "InventoryMovement" ADD CONSTRAINT "InventoryMovement_one_subject" CHECK ((("inventoryItemId" IS NULL) <> ("specimenId" IS NULL)));

-- stock can never go negative or over-reserve
ALTER TABLE "InventoryItem" ADD CONSTRAINT "InventoryItem_stock" CHECK ("onHand" >= 0 AND "reserved" >= 0 AND "reserved" <= "onHand");

-- money is never negative
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_money" CHECK ("unitPriceCents" >= 0 AND "quantity" > 0);
ALTER TABLE "Specimen" ADD CONSTRAINT "Specimen_price" CHECK ("priceCents" >= 0);
ALTER TABLE "ProductVariant" ADD CONSTRAINT "ProductVariant_price" CHECK ("priceCents" >= 0);

-- reservation consistency
ALTER TABLE "Specimen" ADD CONSTRAINT "Specimen_reservation" CHECK (("status" = 'RESERVED') = ("reservedOrderId" IS NOT NULL));

-- starting values: CF-10001 and 0001 for each specimen prefix in use
INSERT INTO "OrderSequence" ("id", "nextValue") VALUES (1, 10001);
INSERT INTO "SpecimenSequence" ("prefix", "nextValue") VALUES ('SPS', 1), ('LPS', 1), ('MUS', 1);
