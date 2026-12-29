-- Pre-order equipment (docs/superpowers/specs/2026-12-29-pre-order-design.md): ordered in for each customer, never
-- stocked. Checkout and payment take no stock for a pre-order line; an order with one waits for it as a whole.

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "hasPreOrder" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "preOrderArrivedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "OrderItem" ADD COLUMN     "preOrder" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "preOrder" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "preOrderWait" TEXT;

-- Hand-written: only a counted, non-livestock product can be a pre-order, and it always says how long the wait is.
ALTER TABLE "Product" ADD CONSTRAINT "Product_pre_order" CHECK (
  NOT "preOrder" OR ("inventoryModel" = 'QUANTITY' AND NOT "isLivestock" AND length(btrim(coalesce("preOrderWait", ''))) BETWEEN 1 AND 60)
);

-- Arrival is only recorded on an order that has a pre-order line.
ALTER TABLE "Order" ADD CONSTRAINT "Order_pre_order_arrival" CHECK ("preOrderArrivedAt" IS NULL OR "hasPreOrder");
