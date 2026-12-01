-- Security review M1: at most two open holds (unpaid orders whose hold hasn't ended) per visitor and per email.
-- The visitor's rate-limit key (IPv4 address or IPv6 /64) is kept on the order, and open holds are found by status
-- and hold end.
ALTER TABLE "Order" ADD COLUMN "placedIpKey" TEXT;

CREATE INDEX "Order_status_reservationExpiresAt_idx" ON "Order"("status", "reservationExpiresAt");
