-- CreateTable
CREATE TABLE "Outlet" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "shortName" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "addressLines" TEXT[],
    "postalCode" TEXT NOT NULL,
    "hours" JSONB NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Outlet_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Outlet_slug_key" ON "Outlet"("slug");

-- CreateIndex
CREATE INDEX "Outlet_active_sortOrder_idx" ON "Outlet"("active", "sortOrder");

-- The founding outlets, confirmed by the owner on 2 Dec 2026 (they replace `stores` in src/config/placeholders.ts).
-- The block between the markers is also run by the TEST seed and the integration tests' reset (prisma/founding-outlets.ts),
-- so the facts live here only.
-- founding-outlets:begin
INSERT INTO "Outlet" ("id", "name", "shortName", "slug", "addressLines", "postalCode", "hours", "sortOrder", "active", "createdAt", "updatedAt") VALUES
  ('outlet_changi_road', 'Changi Road (Hexacube)', 'Changi Road', 'changi-road', ARRAY['160 Changi Road', '#B1-04 Hexacube'], '419728',
   '{"Monday":{"opens":"12:00","closes":"20:00"},"Tuesday":{"opens":"12:00","closes":"20:00"},"Wednesday":{"opens":"12:00","closes":"20:00"},"Thursday":{"opens":"12:00","closes":"20:00"},"Friday":{"opens":"12:00","closes":"20:00"},"Saturday":{"opens":"12:00","closes":"20:00"},"Sunday":{"opens":"12:00","closes":"20:00"}}'::jsonb,
   0, true, (now() AT TIME ZONE 'UTC'), (now() AT TIME ZONE 'UTC')),
  ('outlet_yishun', 'Yishun', 'Yishun', 'yishun', ARRAY['236 Yishun Ring Road'], '760236',
   '{"Monday":{"opens":"12:00","closes":"19:00"},"Tuesday":{"opens":"12:00","closes":"19:00"},"Wednesday":{"opens":"12:00","closes":"19:00"},"Thursday":{"opens":"12:00","closes":"19:00"},"Friday":{"opens":"12:00","closes":"19:00"},"Saturday":{"opens":"12:00","closes":"19:00"}}'::jsonb,
   1, true, (now() AT TIME ZONE 'UTC'), (now() AT TIME ZONE 'UTC'))
ON CONFLICT ("id") DO NOTHING;
-- founding-outlets:end
