import "server-only";
import { writeWorkbook, type SheetColumn, type SheetValue } from "@/lib/xlsx";
import { writeAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/auth/session";
import { requireCan, run, type Result } from "@/modules/shared/service";
import { sgDay } from "@/modules/shared/table-query";
import { describeProductFilters, describeProductSort, STATUS_LABEL, TYPE_LABEL, type ProductQuery } from "./product-query";
import { listProducts } from "./products";

/** The Products list as an Excel sheet: exactly the rows the table shows, in the same order. */
const COLUMNS: SheetColumn[] = [
  { header: "Name", key: "name", type: "text", width: 32 },
  { header: "Category", key: "category", type: "text", width: 16 },
  { header: "Sub-category", key: "subCategory", type: "text", width: 20 },
  { header: "Brand", key: "brand", type: "text", width: 18 },
  { header: "Type", key: "type", type: "text", width: 10 },
  { header: "Status", key: "status", type: "text", width: 12 },
  { header: "Lowest price", key: "low", type: "money", width: 13 },
  { header: "Highest price", key: "high", type: "money", width: 13 },
  { header: "Sizes", key: "sizes", type: "int", width: 8 },
  { header: "Available", key: "available", type: "int", width: 10 },
  { header: "Reserved", key: "reserved", type: "int", width: 10 },
  { header: "On hand", key: "onHand", type: "int", width: 10 },
  { header: "Low/out", key: "flag", type: "text", width: 10 },
  { header: "Photos", key: "photos", type: "int", width: 8 },
  { header: "Updated", key: "updated", type: "datetime", width: 18 },
];

const sgTime = (d: Date) =>
  new Intl.DateTimeFormat("en-SG", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Singapore" }).format(
    d,
  );

export function exportProducts(actor: Actor, query: Omit<ProductQuery, "view">): Promise<Result<{ file: Buffer; filename: string; rows: number }>> {
  return run(async () => {
    await requireCan(actor, "catalog.edit", "You don't have permission to see products.");
    const listed = await listProducts(actor, query);
    if (!listed.ok) throw new Error(listed.error);
    const { products, facets } = listed;

    const rows: Record<string, SheetValue>[] = products.map((p) => ({
      name: p.name,
      category: p.topCategory,
      subCategory: p.subCategory,
      brand: p.brandName,
      type: TYPE_LABEL[p.type],
      status: STATUS_LABEL[p.status],
      low: p.lowestPriceCents,
      high: p.highestPriceCents,
      sizes: p.sizes,
      available: p.available,
      reserved: p.reserved,
      onHand: p.onHand,
      flag: p.stock === "low" || p.stock === "out" ? (p.stock === "low" ? "Low" : "Out") : null,
      photos: p.photos,
      updated: p.updatedAt,
    }));

    // The Stock columns count active sizes (what is on sale). Stock left on archived sizes is in Inventory.
    const archivedWithStock = products.reduce((n, p) => n + p.archivedWithStock, 0);
    const names = {
      categories: new Map(facets.categories.map((c) => [c.id, c.name])),
      brands: new Map(facets.brands.map((b) => [b.id, b.name])),
    };
    const filters =
      describeProductFilters(query, names)
        .map((f) => f.text)
        .join("; ") || "None (all products)";
    const now = new Date();
    const file = await writeWorkbook({ name: "Products", columns: COLUMNS, rows }, [
      ["Exported by", `${actor.name} (${actor.email})`],
      ["Exported at", sgTime(now)],
      ["Filters", filters],
      ["Sort", describeProductSort(query.sort)],
      ["Rows", rows.length],
      ...(archivedWithStock ? ([["Archived sizes with stock", archivedWithStock]] as [string, number][]) : []),
    ]);
    await writeAudit({
      actorUserId: actor.id,
      actorType: "USER",
      action: "product.exported",
      entityType: "product",
      entityId: "export",
      after: { filters, rows: rows.length },
    });
    return { file, filename: `coral-fanatics-products-${sgDay(now)}.xlsx`, rows: rows.length };
  });
}
