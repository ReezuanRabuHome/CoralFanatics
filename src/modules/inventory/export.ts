import "server-only";
import { writeWorkbook, type SheetColumn, type SheetValue } from "@/lib/xlsx";
import { writeAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/auth/session";
import { requireCan, run, type Result } from "@/modules/shared/service";
import { sgDay } from "@/modules/shared/table-query";
import {
  describeMovementFilters,
  describeStockFilters,
  describeStockSort,
  MOVEMENT_EXPORT_LIMIT,
  MOVEMENT_LABEL,
  movementExportNote,
  STATE_LABEL,
  type MovementQuery,
  type StockQuery,
} from "./query";
import { listMovements, listStock } from "./service";

type Exported = Result<{ file: Buffer; filename: string; rows: number }>;

const STOCK_COLUMNS: SheetColumn[] = [
  { header: "Product", key: "product", type: "text", width: 32 },
  { header: "Size", key: "size", type: "text", width: 18 },
  { header: "SKU", key: "sku", type: "text", width: 16 },
  { header: "Outlet", key: "outlet", type: "text", width: 22 },
  { header: "Category", key: "category", type: "text", width: 16 },
  { header: "Sub-category", key: "subCategory", type: "text", width: 20 },
  { header: "Price", key: "price", type: "money", width: 12 },
  { header: "On hand", key: "onHand", type: "int", width: 10 },
  { header: "Reserved", key: "reserved", type: "int", width: 10 },
  { header: "Available", key: "available", type: "int", width: 10 },
  { header: "Low-stock number", key: "threshold", type: "int", width: 16 },
  { header: "Stock", key: "state", type: "text", width: 10 },
  { header: "Archived", key: "archived", type: "text", width: 10 },
];

const MOVEMENT_COLUMNS: SheetColumn[] = [
  { header: "When", key: "at", type: "datetime", width: 18 },
  { header: "Product", key: "product", type: "text", width: 32 },
  { header: "Size", key: "size", type: "text", width: 18 },
  { header: "SKU", key: "sku", type: "text", width: 16 },
  { header: "Outlet", key: "outlet", type: "text", width: 22 },
  { header: "Type", key: "type", type: "text", width: 16 },
  { header: "Change", key: "delta", type: "int", width: 10 },
  { header: "On hand after", key: "after", type: "int", width: 14 },
  { header: "Amount", key: "amount", type: "money", width: 12 },
  { header: "Reference", key: "reference", type: "text", width: 20 },
  { header: "Note", key: "note", type: "text", width: 40 },
  { header: "By", key: "by", type: "text", width: 18 },
];

const sgTime = (d: Date) =>
  new Intl.DateTimeFormat("en-SG", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Singapore" }).format(
    d,
  );

/** The Stock list as an Excel sheet: exactly the rows the table shows, in the same order. */
export function stockExport(actor: Actor, query: StockQuery): Promise<Exported> {
  return run(async () => {
    await requireCan(actor, "inventory.adjust", "You don't have permission to see stock.");
    const listed = await listStock(actor, query);
    if (!listed.ok) throw new Error(listed.error);
    const rows: Record<string, SheetValue>[] = listed.rows.map((r) => ({
      product: r.productName,
      size: r.variantName,
      sku: r.sku,
      outlet: r.outletActive ? r.outletName : `${r.outletName} (closed)`,
      category: r.topCategory,
      subCategory: r.subCategory,
      price: r.priceCents,
      onHand: r.onHand,
      reserved: r.reserved,
      available: r.available,
      threshold: r.lowStockThreshold,
      state: STATE_LABEL[r.state],
      archived: r.archived ? "Archived" : null,
    }));
    const names = {
      categories: new Map(listed.facets.categories.map((c) => [c.id, c.name])),
      products: new Map(listed.facets.products.map((p) => [p.id, p.name])),
      outlets: new Map(listed.facets.outlets.map((o) => [o.id, o.name])),
    };
    const filters =
      describeStockFilters(query, names)
        .map((f) => f.text)
        .join("; ") || "None (all sizes)";
    const now = new Date();
    const file = await writeWorkbook({ name: "Stock", columns: STOCK_COLUMNS, rows }, [
      ["Exported by", `${actor.name} (${actor.email})`],
      ["Exported at", sgTime(now)],
      ["Filters", filters],
      ["Sort", describeStockSort(query.sort)],
      ["Rows", rows.length],
    ]);
    await writeAudit({
      actorUserId: actor.id,
      actorType: "USER",
      action: "stock.exported",
      entityType: "inventory",
      entityId: "export",
      after: { filters, rows: rows.length },
    });
    return { file, filename: `coral-fanatics-stock-${sgDay(now)}.xlsx`, rows: rows.length };
  });
}

/** The stock history as an Excel sheet, newest first, with the same filters as the page. The page shows the latest 500 rows; the export goes up to 5,000. */
export function movementsExport(actor: Actor, query: MovementQuery, limit: number = MOVEMENT_EXPORT_LIMIT): Promise<Exported> {
  return run(async () => {
    await requireCan(actor, "inventory.adjust", "You don't have permission to see stock.");
    const listed = await listMovements(actor, query, limit);
    if (!listed.ok) throw new Error(listed.error);
    const rows: Record<string, SheetValue>[] = listed.rows.map((m) => ({
      at: m.at,
      product: m.productName,
      size: m.variantName,
      sku: m.sku,
      outlet: m.outletName,
      type: MOVEMENT_LABEL[m.type],
      delta: m.delta,
      after: m.onHandAfter,
      amount: m.amountCents,
      reference: m.reference,
      note: m.note,
      by: m.userName,
    }));
    const names = {
      products: new Map(listed.facets.products.map((p) => [p.id, p.name])),
      users: new Map(listed.facets.users.map((u) => [u.id, u.name])),
      outlets: new Map(listed.facets.outlets.map((o) => [o.id, o.name])),
    };
    const filters =
      describeMovementFilters(query, names)
        .map((f) => f.text)
        .join("; ") || "None (all stock changes)";
    const now = new Date();
    const file = await writeWorkbook({ name: "Stock history", columns: MOVEMENT_COLUMNS, rows }, [
      ["Exported by", `${actor.name} (${actor.email})`],
      ["Exported at", sgTime(now)],
      ["Filters", filters],
      ["Sort", "Newest first"],
      ["Rows", rows.length],
      ...(listed.truncated ? ([["Note", movementExportNote(limit)]] as [string, string][]) : []),
    ]);
    await writeAudit({
      actorUserId: actor.id,
      actorType: "USER",
      action: "stock.movements.exported",
      entityType: "inventory",
      entityId: "export",
      after: { filters, rows: rows.length, ...(listed.truncated ? { cutAt: limit } : {}) },
    });
    return { file, filename: `coral-fanatics-stock-history-${sgDay(now)}.xlsx`, rows: rows.length };
  });
}
