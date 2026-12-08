-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "memberCode" TEXT,
ADD COLUMN     "memberCovers" JSONB,
ADD COLUMN     "memberRatePercent" INTEGER,
ADD COLUMN     "membershipId" TEXT;

-- CreateTable
CREATE TABLE "Membership" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "note" TEXT,
    "ratePercent" INTEGER NOT NULL,
    "coversAll" BOOLEAN NOT NULL DEFAULT true,
    "coverSectionIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "startsOn" DATE NOT NULL,
    "endsOn" DATE NOT NULL,
    "endedAt" TIMESTAMP(3),
    "endReason" TEXT,
    "detailsRemovedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Membership_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MembershipCode" (
    "code" TEXT NOT NULL,
    "membershipId" TEXT NOT NULL,
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "retiredAt" TIMESTAMP(3),

    CONSTRAINT "MembershipCode_pkey" PRIMARY KEY ("code")
);

-- CreateIndex
CREATE UNIQUE INDEX "Membership_code_key" ON "Membership"("code");

-- CreateIndex
CREATE INDEX "Membership_endsOn_idx" ON "Membership"("endsOn");

-- CreateIndex
CREATE INDEX "Membership_email_idx" ON "Membership"("email");

-- CreateIndex
CREATE INDEX "MembershipCode_membershipId_idx" ON "MembershipCode"("membershipId");

-- CreateIndex
CREATE INDEX "Order_membershipId_idx" ON "Order"("membershipId");

-- AddForeignKey
ALTER TABLE "MembershipCode" ADD CONSTRAINT "MembershipCode_membershipId_fkey" FOREIGN KEY ("membershipId") REFERENCES "Membership"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_membershipId_fkey" FOREIGN KEY ("membershipId") REFERENCES "Membership"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- Hand-written (memberships design)
-- A code is 4 to 20 capital letters and numbers, for the current code and every code ever issued.
ALTER TABLE "Membership" ADD CONSTRAINT "Membership_code_format" CHECK ("code" ~ '^[A-Z0-9]{4,20}$');
ALTER TABLE "MembershipCode" ADD CONSTRAINT "MembershipCode_format" CHECK ("code" ~ '^[A-Z0-9]{4,20}$');
-- The rate is a whole percentage from 1 to 50.
ALTER TABLE "Membership" ADD CONSTRAINT "Membership_rate" CHECK ("ratePercent" BETWEEN 1 AND 50);
-- Start and end days are inclusive: the end is on or after the start.
ALTER TABLE "Membership" ADD CONSTRAINT "Membership_dates" CHECK ("endsOn" >= "startsOn");
-- Everything, or a chosen set of sections: never both, never neither.
ALTER TABLE "Membership" ADD CONSTRAINT "Membership_covers" CHECK ("coverSectionIds" IS NOT NULL AND "coversAll" = (cardinality("coverSectionIds") = 0));
-- Remove details leaves no personal data behind.
ALTER TABLE "Membership" ADD CONSTRAINT "Membership_details_removed" CHECK ("detailsRemovedAt" IS NULL OR ("name" IS NULL AND "email" IS NULL AND "phone" IS NULL AND "note" IS NULL));
-- An order's member snapshot is all or nothing.
ALTER TABLE "Order" ADD CONSTRAINT "Order_member_snapshot" CHECK (
  ("membershipId" IS NULL AND "memberCode" IS NULL AND "memberRatePercent" IS NULL AND "memberCovers" IS NULL)
  OR ("membershipId" IS NOT NULL AND "memberCode" IS NOT NULL AND "memberRatePercent" IS NOT NULL AND "memberCovers" IS NOT NULL)
);
-- The discount is never negative and never more than the items.
ALTER TABLE "Order" ADD CONSTRAINT "Order_discount" CHECK ("discountCents" >= 0 AND "discountCents" <= "subtotalCents");
