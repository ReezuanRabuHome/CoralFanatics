import "server-only";
import { prisma } from "@/lib/db";
import type { Actor } from "@/modules/auth/session";
import { run, type Result } from "@/modules/shared/service";
import { limitOf, num, requireReports, type ListOpts } from "./common";

/**
 * Inventory valuation at cost (Deliverable 6 §8, spec: sizes only): a snapshot of now, not tied to the range. Each
 * active size with a cost price is valued at on hand × cost at each outlet (one row per size and outlet; a size with
 * no stock row has none on hand); the sizes without a cost price are counted, not valued. Corals aren't included.
 * Highest value first, up to the row limit; the totals, and each outlet's share (outlets design), cover every size.
 */

export type ValuationRow = { product: string; size: string; sku: string; outlet: string; onHand: number; costCents: number; valueCents: number };
export type OutletValue = { outlet: string; units: number; valueCents: number };
export type ValuationReport = { rows: ValuationRow[]; totalCents: number; units: number; noCost: number; capped: boolean; byOutlet: OutletValue[] };

export function inventoryValuation(actor: Actor, opts: ListOpts = {}): Promise<Result<ValuationReport>> {
  return run(async () => {
    await requireReports(actor);
    const limit = limitOf(opts);
    const [rows, [t], outlets] = await Promise.all([
      prisma.$queryRaw<{ product: string; size: string; sku: string; outlet: string; onHand: number; costCents: number; value: bigint }[]>`
        SELECT p.name AS product, v.name AS size, v.sku, o.name AS outlet, i."onHand"::int AS "onHand", v."costCents",
          (i."onHand"::bigint * v."costCents") AS value
        FROM "InventoryItem" i JOIN "ProductVariant" v ON v.id = i."variantId" JOIN "Product" p ON p.id = v."productId"
        JOIN "Outlet" o ON o.id = i."outletId"
        WHERE v.status = 'ACTIVE' AND v."costCents" IS NOT NULL AND (i."onHand" > 0 OR o.active)
        UNION ALL
        -- A size with a cost price that no outlet has ever held: listed with none on hand, as before outlets.
        SELECT p.name, v.name, v.sku, '—', 0, v."costCents", 0::bigint
        FROM "ProductVariant" v JOIN "Product" p ON p.id = v."productId"
        WHERE v.status = 'ACTIVE' AND v."costCents" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "InventoryItem" i WHERE i."variantId" = v.id)
        ORDER BY value DESC, product, size, sku, outlet
        LIMIT ${limit + 1}`,
      prisma.$queryRaw<{ total: bigint | null; units: bigint | null; noCost: number }[]>`
        SELECT
          (SELECT SUM(i."onHand"::bigint * v."costCents") FROM "InventoryItem" i JOIN "ProductVariant" v ON v.id = i."variantId"
            WHERE v.status = 'ACTIVE' AND v."costCents" IS NOT NULL) AS total,
          (SELECT SUM(i."onHand")::bigint FROM "InventoryItem" i JOIN "ProductVariant" v ON v.id = i."variantId"
            WHERE v.status = 'ACTIVE' AND v."costCents" IS NOT NULL) AS units,
          (SELECT count(*)::int FROM "ProductVariant" v WHERE v.status = 'ACTIVE' AND v."costCents" IS NULL) AS "noCost"`,
      prisma.$queryRaw<{ outlet: string; units: bigint | null; value: bigint | null }[]>`
        SELECT o.name AS outlet, SUM(i."onHand")::bigint AS units, SUM(i."onHand"::bigint * v."costCents") AS value
        FROM "Outlet" o
        JOIN "InventoryItem" i ON i."outletId" = o.id
        JOIN "ProductVariant" v ON v.id = i."variantId" AND v.status = 'ACTIVE' AND v."costCents" IS NOT NULL
        GROUP BY o.id, o.name, o."sortOrder", o.active
        HAVING o.active OR SUM(i."onHand") > 0
        ORDER BY o."sortOrder", o.name`,
    ]);
    return {
      rows: rows.slice(0, limit).map((r) => ({
        product: r.product,
        size: r.size,
        sku: r.sku,
        outlet: r.outlet,
        onHand: r.onHand,
        costCents: r.costCents,
        valueCents: num(r.value),
      })),
      totalCents: num(t?.total),
      units: num(t?.units),
      noCost: num(t?.noCost),
      capped: rows.length > limit,
      byOutlet: outlets.map((o) => ({ outlet: o.outlet, units: num(o.units), valueCents: num(o.value) })),
    };
  });
}
