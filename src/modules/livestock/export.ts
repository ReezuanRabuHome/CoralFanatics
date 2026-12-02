import "server-only";
import { writeWorkbook, type SheetColumn, type SheetValue } from "@/lib/xlsx";
import { writeAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/auth/session";
import { requireCan, run, type Result } from "@/modules/shared/service";
import { sgDay } from "@/modules/shared/table-query";
import { describeCoralFilters, describeCoralSort, STATUS_LABEL, type CoralQuery } from "./list-query";
import { listCorals } from "./service";

/** The Livestock list as an Excel sheet: exactly the rows the table shows, in the same order. */
const COLUMNS: SheetColumn[] = [
  { header: "ID", key: "code", type: "text", width: 14 },
  { header: "Category", key: "category", type: "text", width: 14 },
  { header: "Sub-category", key: "subCategory", type: "text", width: 18 },
  { header: "Species", key: "species", type: "text", width: 28 },
  { header: "Scientific name", key: "scientificName", type: "text", width: 26 },
  { header: "Size", key: "size", type: "text" },
  { header: "Outlet", key: "outlet", type: "text", width: 22 },
  { header: "Status", key: "status", type: "text", width: 13 },
  { header: "Reason", key: "reason", type: "text", width: 13 },
  { header: "Listed price", key: "price", type: "money", width: 13 },
  { header: "Listed", key: "listed", type: "date", width: 13 },
  { header: "Days listed", key: "days", type: "int", width: 12 },
  { header: "Sold", key: "sold", type: "datetime", width: 18 },
  { header: "Sold where", key: "soldWhere", type: "text", width: 12 },
  { header: "Price paid", key: "paid", type: "money", width: 12 },
  { header: "Marked sold by", key: "soldBy", type: "text", width: 18 },
  { header: "Order", key: "order", type: "text", width: 12 },
  { header: "Notes", key: "notes", type: "text", width: 40 },
];
const REASON: Record<string, string> = { HOLD: "Hold", QUARANTINE: "Quarantine", LOST: "Lost", NOT_FOR_SALE: "Not for sale" };

const sgTime = (d: Date) =>
  new Intl.DateTimeFormat("en-SG", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Singapore" }).format(
    d,
  );

export function exportCorals(actor: Actor, query: Omit<CoralQuery, "view">): Promise<Result<{ file: Buffer; filename: string; rows: number }>> {
  return run(async () => {
    await requireCan(actor, "livestock.status", "You don't have permission to see livestock.");
    const listed = await listCorals(actor, query, { details: true });
    if (!listed.ok) throw new Error(listed.error);
    const { corals, facets } = listed;

    const rows: Record<string, SheetValue>[] = corals.map((c) => ({
      code: c.code,
      category: c.topCategory,
      subCategory: c.subCategory,
      species: c.species,
      scientificName: c.scientificName,
      size: c.sizeNote,
      outlet: c.outlet,
      status: STATUS_LABEL[c.status],
      reason: c.status === "UNAVAILABLE" && c.unavailableReason ? REASON[c.unavailableReason]! : null,
      price: c.priceCents,
      listed: c.publishedAt,
      days: c.daysListed,
      sold: c.status === "SOLD" ? c.soldAt : null,
      soldWhere: c.status === "SOLD" ? (c.soldChannel === "IN_STORE" ? "In store" : c.soldChannel === "ONLINE" ? "Online" : null) : null,
      paid: c.status === "SOLD" ? c.soldPriceCents : null,
      soldBy: c.soldBy,
      order: c.orderNumber,
      notes: c.notes,
    }));

    const names = {
      categories: new Map(facets.categories.map((c) => [c.id, c.name])),
      species: new Map(facets.species.map((s) => [s.id, s.name])),
      outlets: new Map(facets.outlets.map((o) => [o.id, o.name])),
    };
    const filters =
      describeCoralFilters(query, names)
        .map((f) => f.text)
        .join("; ") || "None (every piece)";
    const now = new Date();
    const file = await writeWorkbook({ name: "Corals", columns: COLUMNS, rows }, [
      ["Exported by", `${actor.name} (${actor.email})`],
      ["Exported at", sgTime(now)],
      ["Filters", filters],
      ["Sort", describeCoralSort(query.sort)],
      ["Rows", rows.length],
    ]);
    await writeAudit({
      actorUserId: actor.id,
      actorType: "USER",
      action: "coral.exported",
      entityType: "coral",
      entityId: "export",
      after: { filters, rows: rows.length },
    });
    return { file, filename: `coral-fanatics-corals-${sgDay(now)}.xlsx`, rows: rows.length };
  });
}
