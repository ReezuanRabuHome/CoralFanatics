import "server-only";
import { prisma } from "@/lib/db";
import type { Actor } from "@/modules/auth/session";
import { run, type Result } from "@/modules/shared/service";
import { limitOf, num, requireReports, type ListOpts } from "./common";

/**
 * Inventory valuation at cost (Deliverable 6 §8, spec: sizes only): a snapshot of now, not tied to the range. Each
 * active size with a cost price is valued at on hand × cost (a size with no stock record has none on hand); the sizes
 * without a cost price are counted, not valued. Corals aren't included. Highest value first, up to the row limit; the
 * totals cover every size.
 */

export type ValuationRow = { product: string; size: string; sku: string; onHand: number; costCents: number; valueCents: number };
export type ValuationReport = { rows: ValuationRow[]; totalCents: number; units: number; noCost: number; capped: boolean };

export function inventoryValuation(actor: Actor, opts: ListOpts = {}): Promise<Result<ValuationReport>> {
  return run(async () => {
    await requireReports(actor);
    const limit = limitOf(opts);
    const [rows, [t]] = await Promise.all([
      prisma.$queryRaw<{ product: string; size: string; sku: string; onHand: number; costCents: number; value: bigint }[]>`
        SELECT p.name AS product, v.name AS size, v.sku, COALESCE(i."onHand", 0)::int AS "onHand", v."costCents",
          (COALESCE(i."onHand", 0)::bigint * v."costCents") AS value
        FROM "ProductVariant" v JOIN "Product" p ON p.id = v."productId" LEFT JOIN "InventoryItem" i ON i."variantId" = v.id
        WHERE v.status = 'ACTIVE' AND v."costCents" IS NOT NULL
        ORDER BY value DESC, p.name, v."sortOrder", v.name, v.sku
        LIMIT ${limit + 1}`,
      prisma.$queryRaw<{ total: bigint | null; units: bigint | null; noCost: number }[]>`
        SELECT
          SUM(COALESCE(i."onHand", 0)::bigint * v."costCents") FILTER (WHERE v."costCents" IS NOT NULL) AS total,
          SUM(COALESCE(i."onHand", 0)) FILTER (WHERE v."costCents" IS NOT NULL)::bigint AS units,
          (count(*) FILTER (WHERE v."costCents" IS NULL))::int AS "noCost"
        FROM "ProductVariant" v LEFT JOIN "InventoryItem" i ON i."variantId" = v.id
        WHERE v.status = 'ACTIVE'`,
    ]);
    return {
      rows: rows
        .slice(0, limit)
        .map((r) => ({ product: r.product, size: r.size, sku: r.sku, onHand: r.onHand, costCents: r.costCents, valueCents: num(r.value) })),
      totalCents: num(t?.total),
      units: num(t?.units),
      noCost: num(t?.noCost),
      capped: rows.length > limit,
    };
  });
}
