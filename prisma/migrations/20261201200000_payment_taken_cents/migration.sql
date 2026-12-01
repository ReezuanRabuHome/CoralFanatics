-- What HitPay actually took on a payment (Phase 6 final review, M2): differs from "amountCents" (what was asked for)
-- when the webhook recorded an amount mismatch. Null on older rows: "amountCents" stands for them.
ALTER TABLE "Payment" ADD COLUMN "takenCents" INTEGER;

ALTER TABLE "Payment" ADD CONSTRAINT "Payment_taken" CHECK ("takenCents" IS NULL OR "takenCents" >= 0);
